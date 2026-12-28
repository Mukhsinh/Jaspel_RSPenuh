import { createAdminClient } from '@/lib/supabase/server'
import { invalidateCache } from '@/lib/utils/server-cache'

export interface EmployeePeriodAssignment {
  id: string
  period: string
  employee_id: string
  unit_id: string
  partial_duration_percentage: number
  assignment_type: string
  notes?: string | null
  is_active: boolean
  created_by?: string | null
  created_at?: string
  updated_at?: string
  m_units?: {
    id: string
    name: string
    code?: string
    proportion_percentage?: number
    proportion_umum_percentage?: number
    use_same_proportion?: boolean
    kpi_schema_mode?: string
  } | null
  m_employees?: {
    id: string
    full_name: string
    employee_code?: string
    unit_id: string
    role?: string
    is_active?: boolean
    is_contract?: boolean
    contract_percentage?: number
    [key: string]: any
  } | null
}

/**
 * Resolve an employee's primary unit_id for a given period (snapshot first, then m_employees).
 */
export async function getPrimaryUnitIdForPeriod(
  adminClient: any,
  period: string,
  employeeId: string
): Promise<string | null> {
  const { data: snap } = await adminClient
    .from('t_employee_period_snapshots')
    .select('unit_id')
    .eq('period', period)
    .eq('employee_id', employeeId)
    .maybeSingle()

  if (snap?.unit_id) return snap.unit_id

  const { data: emp } = await adminClient
    .from('m_employees')
    .select('unit_id')
    .eq('id', employeeId)
    .maybeSingle()

  return emp?.unit_id || null
}

/**
 * Fetch active secondary unit assignments for a period, optionally filtered by unitId and/or employeeId.
 * Gracefully returns [] if the table does not exist yet.
 */
export async function fetchPeriodSecondaryAssignments(
  adminClient: any,
  period: string,
  options?: { unitId?: string | null; employeeId?: string | null; includeUnitDetails?: boolean }
): Promise<EmployeePeriodAssignment[]> {
  try {
    const unitSelect = options?.includeUnitDetails
      ? 'id, name, code, proportion_percentage, proportion_umum_percentage, use_same_proportion, kpi_schema_mode'
      : 'id, name, code'

    let query = adminClient
      .from('t_employee_period_assignments')
      .select(`
        id,
        period,
        employee_id,
        unit_id,
        partial_duration_percentage,
        assignment_type,
        notes,
        is_active,
        created_by,
        created_at,
        updated_at,
        m_units (${unitSelect})
      `)
      .eq('period', period)
      .eq('is_active', true)

    if (options?.unitId && options.unitId !== 'all' && options.unitId !== '0') {
      query = query.eq('unit_id', options.unitId)
    }

    if (options?.employeeId && options.employeeId !== 'all') {
      query = query.eq('employee_id', options.employeeId)
    }

    const { data, error } = await query
    if (error) {
      // Gracefully handle if table isn't migrated yet
      if (error.code === '42P01' || error.message?.includes('does not exist')) {
        return []
      }
      console.error('[fetchPeriodSecondaryAssignments] Query error:', error)
      return []
    }

    return (data || []).map((row: any) => ({
      ...row,
      partial_duration_percentage: Number(row.partial_duration_percentage ?? 50),
      m_units: Array.isArray(row.m_units) ? row.m_units[0] : row.m_units
    }))
  } catch (err) {
    console.error('[fetchPeriodSecondaryAssignments] Exception:', err)
    return []
  }
}

/**
 * Check whether an employee is assigned to a specific unit in a period
 * (either as their primary unit OR as an active secondary assignment).
 */
export async function isEmployeeInUnitForPeriod(
  adminClient: any,
  period: string,
  employeeId: string,
  unitId: string
): Promise<boolean> {
  const primaryUnitId = await getPrimaryUnitIdForPeriod(adminClient, period, employeeId)
  if (primaryUnitId === unitId) return true

  const secondary = await fetchPeriodSecondaryAssignments(adminClient, period, {
    employeeId,
    unitId
  })
  return secondary.length > 0
}

/**
 * Add or update a secondary unit assignment for an employee in a specific period.
 * Enforces:
 * - Period is not locked in t_employee_periods
 * - Percentage is strictly > 0 and < 100
 * - Secondary unit is different from primary unit
 * - Sum of all secondary unit percentages for this employee in this period is < 100 (leaving > 0% for primary unit)
 */
export async function upsertSecondaryUnitAssignment(params: {
  period: string
  employeeId: string
  unitId: string
  partialDurationPercentage: number
  assignmentType?: 'secondary' | 'mutation'
  notes?: string
  createdBy?: string
}): Promise<{ success: boolean; data?: any; error?: string }> {
  try {
    const adminClient = await createAdminClient()
    const {
      period,
      employeeId,
      unitId,
      partialDurationPercentage,
      assignmentType = 'secondary',
      notes,
      createdBy
    } = params

    if (!period || !employeeId || !unitId) {
      return { success: false, error: 'Periode, pegawai, dan unit kerja wajib diisi.' }
    }

    const pct = Number(partialDurationPercentage)
    if (isNaN(pct) || pct <= 0 || pct >= 100) {
      return {
        success: false,
        error: 'Persentase durasi tidak penuh untuk unit tambahan harus di antara 1% hingga 99%.'
      }
    }

    // 1. Check if period is locked
    const { data: periodRow } = await adminClient
      .from('t_employee_periods')
      .select('is_locked, period_name')
      .eq('period', period)
      .maybeSingle()

    if (periodRow?.is_locked) {
      return {
        success: false,
        error: `Periode ${periodRow.period_name || period} telah dikunci. Penugasan unit ganda tidak dapat diubah.`
      }
    }

    // 2. Resolve actual employee_id if snapshot id was passed
    let actualEmployeeId = employeeId
    const { data: snapById } = await adminClient
      .from('t_employee_period_snapshots')
      .select('employee_id')
      .eq('id', employeeId)
      .maybeSingle()

    if (snapById?.employee_id) {
      actualEmployeeId = snapById.employee_id
    }

    // 3. Check primary unit
    const primaryUnitId = await getPrimaryUnitIdForPeriod(adminClient, period, actualEmployeeId)
    if (!primaryUnitId) {
      return { success: false, error: 'Data pegawai tidak ditemukan.' }
    }

    if (primaryUnitId === unitId) {
      return {
        success: false,
        error: 'Unit tambahan tidak boleh sama dengan unit utama pegawai pada periode ini.'
      }
    }

    // 4. Validate total secondary percentage < 100% (so primary unit retains > 0%)
    const existingSecondary = await fetchPeriodSecondaryAssignments(adminClient, period, {
      employeeId: actualEmployeeId
    })

    const otherSecondarySum = existingSecondary
      .filter(a => a.unit_id !== unitId)
      .reduce((sum, a) => sum + Number(a.partial_duration_percentage || 0), 0)

    if (otherSecondarySum + pct >= 100) {
      return {
        success: false,
        error: `Total persentase unit tambahan (${otherSecondarySum + pct}%) harus kurang dari 100% agar unit utama tetap memiliki porsi durasi.`
      }
    }

    // 5. Upsert assignment
    const payload = {
      period,
      employee_id: actualEmployeeId,
      unit_id: unitId,
      partial_duration_percentage: pct,
      assignment_type: assignmentType,
      notes: notes || null,
      is_active: true,
      created_by: createdBy || null,
      updated_at: new Date().toISOString()
    }

    const { data, error } = await adminClient
      .from('t_employee_period_assignments')
      .upsert([payload], { onConflict: 'period,employee_id,unit_id' })
      .select()
      .single()

    if (error) {
      return { success: false, error: error.message }
    }

    invalidateCache('assessment_status:')

    return { success: true, data }
  } catch (err: any) {
    console.error('[upsertSecondaryUnitAssignment] Error:', err)
    return { success: false, error: err.message || 'Gagal menyimpan penugasan unit tambahan' }
  }
}

/**
 * Delete a secondary unit assignment by ID.
 */
export async function deleteSecondaryUnitAssignment(
  id: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const adminClient = await createAdminClient()

    const { data: existing } = await adminClient
      .from('t_employee_period_assignments')
      .select('id, period')
      .eq('id', id)
      .maybeSingle()

    if (!existing) {
      return { success: false, error: 'Data penugasan tidak ditemukan.' }
    }

    const { data: periodRow } = await adminClient
      .from('t_employee_periods')
      .select('is_locked, period_name')
      .eq('period', existing.period)
      .maybeSingle()

    if (periodRow?.is_locked) {
      return {
        success: false,
        error: `Periode ${periodRow.period_name || existing.period} telah dikunci. Penugasan tidak dapat dihapus.`
      }
    }

    const { error } = await adminClient
      .from('t_employee_period_assignments')
      .delete()
      .eq('id', id)

    if (error) {
      return { success: false, error: error.message }
    }

    invalidateCache('assessment_status:')

    return { success: true }
  } catch (err: any) {
    console.error('[deleteSecondaryUnitAssignment] Error:', err)
    return { success: false, error: err.message || 'Gagal menghapus penugasan unit tambahan' }
  }
}


import { NextRequest, NextResponse } from 'next/server'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { isMedicalUnit, isPartialEligibleUnit } from '@/lib/utils/medical-unit'
import { getAuthenticatedUser } from '@/lib/supabase/auth-helper'
import { getOrSetCache } from '@/lib/utils/server-cache'
import { fetchPeriodSecondaryAssignments } from '@/lib/services/employee-period-assignment.service'

/**
 * Paginated fetch to bypass Supabase's default 1000-row limit.
 * Fetches all rows by iterating through pages.
 */
async function fetchAllRows(client: any, table: string, selectFields: string, filters: (q: any) => any, pageSize: number = 1000): Promise<any[]> {
  const allRows: any[] = []
  let page = 0
  while (true) {
    const from = page * pageSize
    const to = from + pageSize - 1
    let query = client.from(table).select(selectFields).range(from, to)
    query = filters(query)
    const { data, error } = await query
    if (error) {
      console.error(`[fetchAllRows] Error fetching ${table} page ${page}:`, error)
      break
    }
    if (data && data.length > 0) {
      allRows.push(...data)
      if (data.length < pageSize) break
      page++
    } else {
      break
    }
  }
  return allRows
}

interface AssessmentStatus {
  employee_id: string
  full_name: string
  unit_id: string
  unit_name: string
  period: string
  total_indicators: number
  assessed_indicators: number
  status: string
  completion_percentage: number
  role?: string
}

export async function GET(request: NextRequest) {
  try {
    const supabase = await createClient()

    // Check authentication
    const user = await getAuthenticatedUser(supabase, request)
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    // Use admin client to bypass RLS for employee lookup
    const adminClient = await createAdminClient()

    // Try by user_id first
    let currentEmployee: any = null
    const { data: byUserId } = await adminClient
      .from('m_employees')
      .select('id, role, unit_id, full_name')
      .eq('user_id', user.id)
      .maybeSingle()

    if (byUserId) {
      currentEmployee = byUserId
    } else {
      const appRole = user.app_metadata?.role
      const userRole = user.user_metadata?.role
      const email = user.email

      const isSuperAdmin =
        appRole === 'superadmin' ||
        userRole === 'superadmin' ||
        email === 'admin@sungaipenuh.com'

      if (isSuperAdmin) {
        currentEmployee = {
          id: user.id,
          full_name: 'Super Administrator',
          role: 'superadmin',
          unit_id: '0'
        }
      } else {
        console.error('No employee record linked to user id:', user.id)
        return NextResponse.json({ error: 'Employee record not found. Please contact admin to link your account.' }, { status: 404 })
      }
    }

    const { searchParams } = new URL(request.url)
    const period = searchParams.get('period')
    const status = searchParams.get('status')
    const requestedUnitId = searchParams.get('unit_id')

    if (!period) {
      return NextResponse.json({ error: 'Period is required' }, { status: 400 })
    }

    // STUCT UNIT ISOLATION & FILTERING
    const userRole = currentEmployee.role
    const userUnitId = currentEmployee.unit_id

    const revenueType = searchParams.get('revenue_type') || 'bpjs'
    let employeesData: AssessmentStatus[] = []

    // 1. Get SUPERADMIN unit IDs to exclude (cached for 2 min to reduce DB load)
    const rawUnits = await getOrSetCache('m_units:all', 120_000, async () => {
      const { data } = await adminClient.from('m_units').select('id, code, name')
      return data || []
    })

    const adminUnitIds = rawUnits
      .filter((u: any) => {
        const code = String(u.code || '').toUpperCase()
        const name = String(u.name || '').toUpperCase()
        return code === 'ADMIN' || code === 'SUPERADMIN' || name.includes('SUPERADMIN')
      })
      .map((u: any) => u.id)

    // Check if snapshot exists for period
    const { count: snapCount } = await adminClient
      .from('t_employee_period_snapshots')
      .select('id', { count: 'exact', head: true })
      .eq('period', period)

    const useSnapshot = Boolean(snapCount && snapCount > 0)

    // For unit manager, resolve assigned unit for this period if snapshot is used
    let effectiveUserUnitId = userUnitId
    if (useSnapshot && userRole === 'unit_manager' && currentEmployee.id) {
      const { data: snapManager } = await adminClient
        .from('t_employee_period_snapshots')
        .select('unit_id')
        .eq('period', period)
        .eq('employee_id', currentEmployee.id)
        .maybeSingle()
      if (snapManager?.unit_id) {
        effectiveUserUnitId = snapManager.unit_id
      }
    }

    let empQuery = useSnapshot
      ? adminClient
          .from('t_employee_period_snapshots')
          .select(`
              employee_id,
              full_name,
              unit_id,
              role,
              is_contract,
              contract_percentage,
              is_active,
              m_units (
                id,
                name,
                code
              )
            `)
          .eq('period', period)
          .eq('is_active', true)
          .neq('role', 'superadmin')
        .neq('role', 'superadmin_kepegawaian')
      : adminClient
          .from('m_employees')
          .select(`
              id,
              full_name,
              unit_id,
              role,
              is_contract,
              contract_percentage,
              is_active,
              m_units (
                id,
                name,
                code
              )
            `)
          .eq('is_active', true)
          .neq('role', 'superadmin')
        .neq('role', 'superadmin_kepegawaian')

    // Exclude SUPERADMIN unit
    if (adminUnitIds.length > 0) {
      empQuery = empQuery.not('unit_id', 'in', `(${adminUnitIds.join(',')})`)
    }

    if (userRole === 'unit_manager' && effectiveUserUnitId) {
      // Unit manager is strictly restricted to their own assigned unit for this period
      empQuery = empQuery.eq('unit_id', effectiveUserUnitId)
    } else if (requestedUnitId && requestedUnitId !== 'all') {
      empQuery = empQuery.eq('unit_id', requestedUnitId)
    }

    const { data: rawDirectEmps, error: directErr } = await empQuery.order('full_name')

    // Filter out superadmin role AND superadmin unit employees (matching /pegawai logic strictly)
    const validDirectEmps = (rawDirectEmps || []).filter((item: any) => {
      if (item.role === 'superadmin') return false
      if (item.is_active === false) return false
      const unit = Array.isArray(item.m_units) ? item.m_units[0] : item.m_units
      const code = String(unit?.code || '').toUpperCase()
      const name = String(unit?.name || '').toUpperCase()
      if (code === 'ADMIN' || code === 'SUPERADMIN' || name.includes('SUPERADMIN')) return false
      return true
    })

    const directEmps: any[] = validDirectEmps.map((e: any) => {
      const unit = Array.isArray(e.m_units) ? e.m_units[0] : e.m_units
      return {
        ...e,
        id: useSnapshot ? e.employee_id : e.id,
        employee_id: useSnapshot ? e.employee_id : e.id,
        m_units: unit || undefined,
        is_secondary_unit: false,
        has_secondary_unit: false,
        default_partial_duration_percentage: undefined as number | undefined,
        assignment_notes: null as string | null
      }
    })

    // Fetch ALL active secondary unit assignments for this period
    // Non-concurrent ('mutation'/'secondary') splits force Durasi Tidak Penuh on primary unit.
    // Concurrent ('concurrent' / Rangkap Jabatan Penuh) keeps primary unit at 100% independently!
    const allPeriodSecondaryAssignments = await fetchPeriodSecondaryAssignments(adminClient, period)
    const empPartialSecondaryPctSumMap = new Map<string, number>()
    const empHasConcurrentSet = new Set<string>()
    for (const a of allPeriodSecondaryAssignments) {
      if (a.assignment_type === 'concurrent') {
        empHasConcurrentSet.add(a.employee_id)
      } else {
        empPartialSecondaryPctSumMap.set(
          a.employee_id,
          (empPartialSecondaryPctSumMap.get(a.employee_id) || 0) + Number(a.partial_duration_percentage || 0)
        )
      }
    }

    // Mark primary rows that have partial secondary unit splits (or concurrent badge)
    for (const emp of directEmps) {
      const secSum = empPartialSecondaryPctSumMap.get(emp.id)
      if (secSum && secSum > 0) {
        emp.has_secondary_unit = true
        emp.default_partial_duration_percentage = Math.max(1, Number((100 - secSum).toFixed(2)))
      }
      if (empHasConcurrentSet.has(emp.id)) {
        emp.is_concurrent_unit = true
        emp.assignment_type = 'concurrent'
      }
    }

    // Filter secondary assignments matching current unit filter / unit_manager scope
    const targetUnitFilter =
      userRole === 'unit_manager' && effectiveUserUnitId
        ? effectiveUserUnitId
        : (requestedUnitId && requestedUnitId !== 'all' ? requestedUnitId : null)

    const matchingSecondary = allPeriodSecondaryAssignments.filter(a => {
      if (adminUnitIds.includes(a.unit_id)) return false
      if (targetUnitFilter && a.unit_id !== targetUnitFilter) return false
      return true
    })

    if (matchingSecondary.length > 0) {
      const existingEmpUnitKeys = new Set(directEmps.map((e: any) => `${e.id}:${e.unit_id}`))
      const neededEmpIds = Array.from(
        new Set(
          matchingSecondary
            .filter(a => !existingEmpUnitKeys.has(`${a.employee_id}:${a.unit_id}`))
            .map(a => a.employee_id)
        )
      )

      if (neededEmpIds.length > 0) {
        const empInfoMap = new Map<string, any>()
        if (useSnapshot) {
          const { data: snapInfos } = await adminClient
            .from('t_employee_period_snapshots')
            .select('employee_id, full_name, role, is_contract, contract_percentage, is_active')
            .eq('period', period)
            .in('employee_id', neededEmpIds)
          for (const s of (snapInfos || [])) {
            empInfoMap.set(s.employee_id, s)
          }
        }
        const missingIds = neededEmpIds.filter(id => !empInfoMap.has(id))
        if (missingIds.length > 0) {
          const { data: masterInfos } = await adminClient
            .from('m_employees')
            .select('id, full_name, role, is_contract, contract_percentage, is_active')
            .in('id', missingIds)
          for (const m of (masterInfos || [])) {
            empInfoMap.set(m.id, m)
          }
        }

        for (const a of matchingSecondary) {
          const key = `${a.employee_id}:${a.unit_id}`
          if (existingEmpUnitKeys.has(key)) continue
          const info = empInfoMap.get(a.employee_id)
          if (!info || info.is_active === false || info.role === 'superadmin' || info.role === 'superadmin_kepegawaian') continue
          existingEmpUnitKeys.add(key)
          directEmps.push({
            id: a.employee_id,
            employee_id: a.employee_id,
            full_name: info.full_name,
            unit_id: a.unit_id,
            role: info.role || 'employee',
            is_contract: info.is_contract,
            contract_percentage: info.contract_percentage,
            is_active: true,
            m_units: a.m_units || undefined,
            is_secondary_unit: true,
            has_secondary_unit: false,
            is_concurrent_unit: a.assignment_type === 'concurrent',
            assignment_type: a.assignment_type || 'secondary',
            default_partial_duration_percentage: Number(a.partial_duration_percentage ?? (a.assignment_type === 'concurrent' ? 100 : 50)),
            assignment_notes: a.notes || null
          })
        }

        directEmps.sort((a: any, b: any) => String(a.full_name || '').localeCompare(String(b.full_name || '')))
      }
    }

    if (!directErr && directEmps) {
      // Step 1: Preload kpi unit schemas and active categories (cached for 2 min)
      const unitsData = await getOrSetCache('m_units:schemas', 120_000, async () => {
        const { data } = await adminClient.from('m_units').select('id, kpi_schema_mode')
        return data || []
      })
      const unitSchemaMap = new Map((unitsData || []).map((u: any) => [u.id, u.kpi_schema_mode]))

      const categoriesData = await getOrSetCache('m_kpi_categories:active', 120_000, async () => {
        const { data } = await adminClient
          .from('m_kpi_categories')
          .select('id, unit_id, revenue_type')
          .eq('is_active', true)
        return data || []
      })

      // Filter categories according to the schema logic matching the assessment form
      const validCategories = (categoriesData || []).filter((c: any) => {
        const schemaMode = unitSchemaMap.get(c.unit_id)
        if (schemaMode === 'different') {
          return c.revenue_type === revenueType || c.revenue_type === 'all' || !c.revenue_type
        }
        return c.revenue_type === 'bpjs' || c.revenue_type === 'all' || !c.revenue_type
      })
      const validCategoryIds = validCategories.map((c: any) => c.id)
      const catToUnitMap = new Map(validCategories.map((c: any) => [c.id, c.unit_id]))

      let indicatorCountMap: Record<string, number> = {}
      let validIndicators: any[] = []
      const indToUnitMap = new Map<string, string>()
      if (validCategoryIds.length > 0) {
        const allActiveIndicators = await getOrSetCache('m_kpi_indicators:active', 120_000, async () => {
          const { data } = await adminClient
            .from('m_kpi_indicators')
            .select('id, category_id')
            .eq('is_active', true)
          return data || []
        })

        const validCatSet = new Set(validCategoryIds)
        validIndicators = allActiveIndicators.filter((ind: any) => validCatSet.has(ind.category_id))
        validIndicators.forEach((ind: any) => {
          const uId = catToUnitMap.get(ind.category_id) as string
          if (uId) {
            indicatorCountMap[uId] = (indicatorCountMap[uId] || 0) + 1
            indToUnitMap.set(ind.id, uId)
          }
        })
      }

      const validIndicatorIds = new Set(validIndicators.map((i: any) => i.id))

      // Get existing assessments for this period and revenue_type (unit-scoped when possible + cached 30s)
      const directEmpIds = Array.from(new Set(directEmps.map((e: any) => e.id)))
      const scopeKey = directEmpIds.length <= 200
        ? `unit:${userRole === 'unit_manager' ? effectiveUserUnitId : (requestedUnitId || 'subset')}:${directEmpIds.length}`
        : 'all'

      const existingAssessments = directEmpIds.length === 0
        ? []
        : await getOrSetCache(
            `assessment_status:rows:${period}:${revenueType}:${scopeKey}`,
            30_000,
            () =>
              fetchAllRows(
                adminClient,
                't_kpi_assessments',
                'employee_id, indicator_id, is_contract, contract_percentage, is_partial_duration, partial_duration_percentage',
                (q: any) => {
                  let qry = q.eq('period', period).or(`revenue_type.eq.${revenueType},revenue_type.is.null`)
                  if (directEmpIds.length <= 200) {
                    qry = qry.in('employee_id', directEmpIds)
                  }
                  return qry
                }
              )
          )

      const assessedCountMap: Record<string, Set<string>> = {}
      const contractStatusMap = new Map<string, { is_contract: boolean; contract_percentage: number }>()
      const partialDurationMap = new Map<string, { is_partial_duration: boolean; partial_duration_percentage: number }>()

      existingAssessments?.forEach((ass: any) => {
        const indUnitId = indToUnitMap.get(ass.indicator_id)
        const compositeKey = indUnitId ? `${ass.employee_id}:${indUnitId}` : ass.employee_id

        if (ass.is_contract !== null && ass.is_contract !== undefined) {
          contractStatusMap.set(compositeKey, {
            is_contract: Boolean(ass.is_contract),
            contract_percentage: ass.contract_percentage !== null && ass.contract_percentage !== undefined ? Number(ass.contract_percentage) : 100
          })
        }
        if (ass.is_partial_duration !== null && ass.is_partial_duration !== undefined) {
          const prevPd = partialDurationMap.get(compositeKey)
          if (!prevPd || (!prevPd.is_partial_duration && Boolean(ass.is_partial_duration))) {
            partialDurationMap.set(compositeKey, {
              is_partial_duration: Boolean(ass.is_partial_duration),
              partial_duration_percentage: ass.partial_duration_percentage !== null && ass.partial_duration_percentage !== undefined ? Number(ass.partial_duration_percentage) : 100
            })
          }
        }
        if (validIndicatorIds.has(ass.indicator_id)) {
          if (!assessedCountMap[compositeKey]) {
            assessedCountMap[compositeKey] = new Set()
          }
          assessedCountMap[compositeKey].add(ass.indicator_id)
        }
      })

      // BPJS fallback for same-schema units when viewing UMUM:
      // If an employee in a 'same' schema unit has no UMUM assessments, use BPJS data
      if (revenueType === 'umum') {
        const empsMissingUmum = Array.from(new Set(
          directEmps
            .filter((emp: any) => {
              const schemaMode = unitSchemaMap.get(emp.unit_id)
              return schemaMode !== 'different' && !assessedCountMap[`${emp.id}:${emp.unit_id}`]
            })
            .map((emp: any) => emp.id)
        ))

        if (empsMissingUmum.length > 0) {
          const bpjsFallback = await fetchAllRows(
            adminClient,
            't_kpi_assessments',
            'employee_id, indicator_id',
            (q: any) => q.eq('period', period).eq('revenue_type', 'bpjs').in('employee_id', empsMissingUmum)
          )
          bpjsFallback?.forEach((ass: any) => {
            if (validIndicatorIds.has(ass.indicator_id)) {
              const indUnitId = indToUnitMap.get(ass.indicator_id)
              const compositeKey = indUnitId ? `${ass.employee_id}:${indUnitId}` : ass.employee_id
              if (!assessedCountMap[compositeKey]) {
                assessedCountMap[compositeKey] = new Set()
              }
              assessedCountMap[compositeKey].add(ass.indicator_id)
            }
          })
        }
      }


      employeesData = directEmps.map((emp: any) => {
        const compositeKey = `${emp.id}:${emp.unit_id}`
        const totalInd = indicatorCountMap[emp.unit_id] || 0
        const assessedInd = assessedCountMap[compositeKey]?.size || 0
        let empStatus = 'Belum Dinilai'
        if (assessedInd > 0) {
          empStatus = (totalInd > 0 && assessedInd >= totalInd) ? 'Selesai' : 'Sebagian'
        }
        const completionPct = totalInd > 0 ? Math.round((assessedInd / totalInd) * 100) : 0

        const isMed = isMedicalUnit(emp.unit_id, (emp.m_units as any)?.name)
        const isPartialUnit = isPartialEligibleUnit(emp.unit_id, (emp.m_units as any)?.name) && (revenueType === 'bpjs' || revenueType === 'umum')
        const cStatus = contractStatusMap.get(compositeKey)

        let isContract = false
        let contractPercentage = 100

        if (isPartialUnit) {
          isContract = cStatus ? cStatus.is_contract : false
          contractPercentage = cStatus && cStatus.contract_percentage !== undefined && cStatus.contract_percentage !== null ? cStatus.contract_percentage : 100
        } else if (isMed) {
          isContract = cStatus ? cStatus.is_contract : Boolean(emp.is_contract)
          contractPercentage = cStatus && cStatus.contract_percentage !== undefined && cStatus.contract_percentage !== null
            ? cStatus.contract_percentage
            : (emp.contract_percentage !== undefined && emp.contract_percentage !== null ? Number(emp.contract_percentage) : 100)
        } else {
          isContract = cStatus ? cStatus.is_contract : Boolean(emp.is_contract)
          contractPercentage = cStatus && cStatus.contract_percentage !== undefined && cStatus.contract_percentage !== null
            ? cStatus.contract_percentage
            : (emp.contract_percentage !== undefined && emp.contract_percentage !== null ? Number(emp.contract_percentage) : 100)
        }

        const pdStatus = partialDurationMap.get(compositeKey)
        const isConcurrentRow = Boolean(emp.is_concurrent_unit)
        const isPartialSplitRow = (!isConcurrentRow && Boolean(emp.is_secondary_unit)) || Boolean(emp.has_secondary_unit)
        const concurrentHasPartialDefault =
          isConcurrentRow &&
          Boolean(emp.is_secondary_unit) &&
          emp.default_partial_duration_percentage !== undefined &&
          Number(emp.default_partial_duration_percentage) < 100

        const isPartialDuration = pdStatus
          ? pdStatus.is_partial_duration
          : (isPartialSplitRow || concurrentHasPartialDefault)
        const partialDurationPercentage = pdStatus && pdStatus.partial_duration_percentage !== undefined && pdStatus.partial_duration_percentage !== null
          ? pdStatus.partial_duration_percentage
          : ((isPartialSplitRow || concurrentHasPartialDefault) && emp.default_partial_duration_percentage !== undefined
              ? emp.default_partial_duration_percentage
              : 100)

        return {
          employee_id: emp.id,
          full_name: emp.full_name,
          unit_id: emp.unit_id,
          unit_name: (emp.m_units as any)?.name || '-',
          period: period,
          total_indicators: totalInd,
          assessed_indicators: assessedInd,
          status: empStatus,
          completion_percentage: completionPct,
          is_contract: isContract,
          contract_percentage: contractPercentage,
          is_partial: isPartialUnit ? isContract : false,
          partial_percentage: isPartialUnit ? contractPercentage : 100,
          is_partial_duration: isPartialDuration,
          partial_duration_percentage: partialDurationPercentage,
          is_secondary_unit: Boolean(emp.is_secondary_unit),
          has_secondary_unit: Boolean(emp.has_secondary_unit),
          is_concurrent_unit: isConcurrentRow,
          assignment_type: emp.assignment_type || null,
          assignment_notes: emp.assignment_notes || null,
          role: emp.role
        }
      })
    }

    // Secondary filter: Exclude superadmins AND employees from SUPERADMIN unit (cached for 2 min)
    const adminUnitInfo = await getOrSetCache('m_units:admin_info', 120_000, async () => {
      const { data } = await adminClient
        .from('m_units')
        .select('id, name')
        .or('code.ilike.ADMIN,name.ilike.SUPERADMIN')
        .maybeSingle()
      return data || null
    })

    const filteredEmployees = employeesData.filter((emp: any) => {
      if (emp.role === 'superadmin') return false
      // Exclude SUPERADMIN unit by id or name
      if (adminUnitInfo && emp.unit_id === adminUnitInfo.id) return false
      if (emp.unit_name?.toUpperCase() === 'SUPERADMIN') return false
      return true
    })

    // Calculate summary statistics matching /api/assessment/status to avoid duplicate queries
    const summary = {
      total_employees: filteredEmployees.length,
      completed: filteredEmployees.filter(s => s.status === 'Selesai').length,
      started: filteredEmployees.filter(s => s.assessed_indicators > 0).length,
      partial: filteredEmployees.filter(s => s.status === 'Sebagian').length,
      not_started: filteredEmployees.filter(s => s.assessed_indicators === 0).length,
      completion_rate: filteredEmployees.length > 0
        ? Math.round((filteredEmployees.filter(s => s.status === 'Selesai').length / filteredEmployees.length) * 100)
        : 0
    }

    let finalEmployees = filteredEmployees
    if (status && ['Belum Dinilai', 'Sebagian', 'Selesai'].includes(status)) {
      finalEmployees = finalEmployees.filter(e => e.status === status)
    }

    return NextResponse.json({
      employees: finalEmployees,
      summary
    })
  } catch (error) {
    console.error('Assessment employees GET error:', error)
    return NextResponse.json(
      { error: 'Failed to fetch employees for assessment' },
      { status: 500 }
    )
  }
}
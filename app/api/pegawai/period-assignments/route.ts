import { NextRequest, NextResponse } from 'next/server'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { getAuthenticatedUser } from '@/lib/supabase/auth-helper'
import { isPegawaiAdmin } from '@/lib/auth-utils'
import {
  fetchPeriodSecondaryAssignments,
  upsertSecondaryUnitAssignment,
  deleteSecondaryUnitAssignment
} from '@/lib/services/employee-period-assignment.service'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const supabase = await createClient()
    const user = await getAuthenticatedUser(supabase, request)
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { searchParams } = new URL(request.url)
    const period = searchParams.get('period')
    const employeeId = searchParams.get('employee_id')
    const unitId = searchParams.get('unit_id')

    if (!period) {
      return NextResponse.json({ error: 'period is required' }, { status: 400 })
    }

    const adminClient = await createAdminClient()
    const assignments = await fetchPeriodSecondaryAssignments(adminClient, period, {
      employeeId,
      unitId
    })

    return NextResponse.json({ success: true, assignments })
  } catch (error: any) {
    console.error('GET /api/pegawai/period-assignments error:', error)
    return NextResponse.json({ error: error.message || 'Gagal memuat penugasan unit tambahan' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient()
    const user = await getAuthenticatedUser(supabase, request)
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    if (!isPegawaiAdmin(user as any)) {
      return NextResponse.json(
        { error: 'Hanya Superadmin / Admin Kepegawaian yang berhak mengatur penugasan unit ganda' },
        { status: 403 }
      )
    }

    const body = await request.json()
    const result = await upsertSecondaryUnitAssignment({
      period: body.period,
      employeeId: body.employee_id,
      unitId: body.unit_id,
      partialDurationPercentage: Number(body.partial_duration_percentage ?? 50),
      assignmentType: body.assignment_type || 'secondary',
      notes: body.notes,
      createdBy: user.user_metadata?.full_name || user.email || 'Admin'
    })

    if (!result.success) {
      return NextResponse.json({ error: result.error }, { status: 400 })
    }

    return NextResponse.json({ success: true, assignment: result.data })
  } catch (error: any) {
    console.error('POST /api/pegawai/period-assignments error:', error)
    return NextResponse.json({ error: error.message || 'Gagal menyimpan penugasan' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const supabase = await createClient()
    const user = await getAuthenticatedUser(supabase, request)
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    if (!isPegawaiAdmin(user as any)) {
      return NextResponse.json(
        { error: 'Hanya Superadmin / Admin Kepegawaian yang berhak menghapus penugasan unit ganda' },
        { status: 403 }
      )
    }

    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')
    if (!id) {
      return NextResponse.json({ error: 'id is required' }, { status: 400 })
    }

    const result = await deleteSecondaryUnitAssignment(id)
    if (!result.success) {
      return NextResponse.json({ error: result.error }, { status: 400 })
    }

    return NextResponse.json({ success: true })
  } catch (error: any) {
    console.error('DELETE /api/pegawai/period-assignments error:', error)
    return NextResponse.json({ error: error.message || 'Gagal menghapus penugasan' }, { status: 500 })
  }
}


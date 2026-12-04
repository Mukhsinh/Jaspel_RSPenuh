import { NextRequest, NextResponse } from 'next/server'
import { getNotifications, getUnreadCount, markAsRead, markAllAsRead } from '@/lib/services/notification.service'
import { createClient } from '@/lib/supabase/server'
import { getAuthenticatedUser } from '@/lib/supabase/auth-helper'

export async function GET(request: NextRequest) {
  try {
    const supabase = await createClient()
    const user = await getAuthenticatedUser(supabase, request)

    const searchParams = request.nextUrl.searchParams
    const unreadOnly = searchParams.get('unreadOnly') === 'true'

    if (!user) {
      return unreadOnly ? NextResponse.json({ count: 0 }) : NextResponse.json([])
    }

    // Get employee record first
    const { data: employee } = await supabase
      .from('m_employees')
      .select('id')
      .eq('user_id', user.id)
      .maybeSingle()

    if (!employee) {
      return unreadOnly ? NextResponse.json({ count: 0 }) : NextResponse.json([])
    }

    if (unreadOnly) {
      try {
        const { count, error } = await getUnreadCount(employee.id, supabase)
        return NextResponse.json({ count: error ? 0 : count })
      } catch (error: any) {
        return NextResponse.json({ count: 0 })
      }
    }

    try {
      const { data, error } = await getNotifications(employee.id, supabase)
      return NextResponse.json(error ? [] : data)
    } catch (error: any) {
      return NextResponse.json([])
    }
  } catch (error: any) {
    const searchParams = request.nextUrl.searchParams
    const unreadOnly = searchParams.get('unreadOnly') === 'true'
    return unreadOnly ? NextResponse.json({ count: 0 }) : NextResponse.json([])
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const supabase = await createClient()
    const user = await getAuthenticatedUser(supabase, request)

    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    // Get employee record for correct user_id mapping
    const { data: employee } = await supabase
      .from('m_employees')
      .select('id')
      .eq('user_id', user.id)
      .maybeSingle()

    if (!employee) {
      return NextResponse.json({ error: 'Employee not found' }, { status: 404 })
    }

    const body = await request.json()
    const { notificationId, markAll } = body

    if (markAll) {
      const { success, error } = await markAllAsRead(employee.id, supabase)

      if (!success) {
        return NextResponse.json({ error }, { status: 500 })
      }

      return NextResponse.json({ success: true })
    }

    if (notificationId) {
      const { success, error } = await markAsRead(notificationId, supabase)

      if (!success) {
        return NextResponse.json({ error }, { status: 500 })
      }

      return NextResponse.json({ success: true })
    }

    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
}

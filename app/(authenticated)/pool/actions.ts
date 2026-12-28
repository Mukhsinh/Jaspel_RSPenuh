'use server'

import { createClient, createAdminClient } from '@/lib/supabase/server'
import { generatePoolOverviewPDF } from '@/lib/export/pdf-export'
import { isSuperAdmin } from '@/lib/auth-utils'
import { revalidatePath } from 'next/cache'

export async function exportPoolReportToPDF(poolId: string) {
    try {
        const supabase = await createClient()
        const { data: { user } } = await supabase.auth.getUser()
        if (!user) {
            throw new Error('Unauthorized')
        }

        const adminClient = await createAdminClient()

        // 1. Get pool metadata
        const { data: pool, error: poolError } = await adminClient
            .from('t_pool')
            .select('*')
            .eq('id', poolId)
            .single()

        if (poolError || !pool) {
            throw new Error(`Pool not found: ${poolError?.message}`)
        }

        // 2. Get revenue items
        const { data: revenueItems, error: revError } = await adminClient
            .from('t_pool_revenue')
            .select('*')
            .eq('pool_id', poolId)
            .order('created_at')

        if (revError) throw revError

        // 3. Get deduction items
        const { data: deductionItems, error: dedError } = await adminClient
            .from('t_pool_deduction')
            .select('*')
            .eq('pool_id', poolId)
            .order('created_at')

        if (dedError) throw dedError

        // 4. Generate PDF
        const pdfBytes = await generatePoolOverviewPDF({
            pool,
            revenueItems: revenueItems || [],
            deductionItems: deductionItems || []
        })

        // 5. Convert to base64 for transport
        return {
            success: true,
            data: Buffer.from(pdfBytes).toString('base64'),
            filename: `Laporan_Pool_${pool.period.replace(/\//g, '-')}.pdf`
        }

    } catch (error: any) {
        console.error('exportPoolReportToPDF error:', error)
        return {
            success: false,
            error: error.message || 'Gagal menghasilkan PDF'
        }
    }
}

/**
 * Batal Setujui Pool (revert approved pool back to draft).
 * Restricted to Superadmin. Also unlocks remunerasi_periode for the same period.
 */
export async function unapprovePoolAction(poolId: string): Promise<{ success: boolean; error?: string }> {
    try {
        const supabase = await createClient()
        const { data: { user } } = await supabase.auth.getUser()
        if (!user) {
            return { success: false, error: 'Pengguna tidak terautentikasi' }
        }

        if (!isSuperAdmin(user as any)) {
            return { success: false, error: 'Hanya Superadmin yang berhak membatalkan persetujuan pool.' }
        }

        const adminClient = await createAdminClient()

        const { data: pool, error: fetchErr } = await adminClient
            .from('t_pool')
            .select('id, period, status')
            .eq('id', poolId)
            .single()

        if (fetchErr || !pool) {
            return { success: false, error: 'Data pool tidak ditemukan.' }
        }

        if (pool.status === 'distributed') {
            return { success: false, error: 'Pool yang sudah berstatus Terdistribusi tidak dapat dibatalkan persetujuannya.' }
        }

        if (pool.status !== 'approved') {
            return { success: false, error: 'Pool ini belum berstatus Disetujui.' }
        }

        const { error: updateErr } = await adminClient
            .from('t_pool')
            .update({
                status: 'draft',
                approved_by: null,
                approved_at: null
            })
            .eq('id', poolId)

        if (updateErr) throw updateErr

        // Keep remunerasi_periode in sync so assessment lock also unlocks cleanly
        await adminClient
            .from('remunerasi_periode')
            .update({ status: 'calculated', updated_at: new Date().toISOString() })
            .eq('periode', pool.period)
            .eq('status', 'approved')

        revalidatePath('/pool')
        revalidatePath('/assessment')
        revalidatePath('/reports')

        return { success: true }
    } catch (error: any) {
        console.error('unapprovePoolAction error:', error)
        return {
            success: false,
            error: error.message || 'Gagal membatalkan persetujuan pool'
        }
    }
}

/**
 * Hapus Pool (only allowed for pools that are still in 'draft' status / belum disetujui).
 * Restricted to Superadmin.
 */
export async function deletePoolAction(poolId: string): Promise<{ success: boolean; error?: string }> {
    try {
        const supabase = await createClient()
        const { data: { user } } = await supabase.auth.getUser()
        if (!user) {
            return { success: false, error: 'Pengguna tidak terautentikasi' }
        }

        if (!isSuperAdmin(user as any)) {
            return { success: false, error: 'Hanya Superadmin yang berhak menghapus pool.' }
        }

        const adminClient = await createAdminClient()

        const { data: pool, error: fetchErr } = await adminClient
            .from('t_pool')
            .select('id, period, status')
            .eq('id', poolId)
            .single()

        if (fetchErr || !pool) {
            return { success: false, error: 'Data pool tidak ditemukan.' }
        }

        if (pool.status !== 'draft') {
            return {
                success: false,
                error: 'Hanya pool berstatus Draft (belum disetujui) yang dapat dihapus. Batalkan persetujuan terlebih dahulu jika ingin menghapus pool ini.'
            }
        }

        // Delete child items first to ensure clean deletion regardless of FK cascade settings
        const { error: revDelErr } = await adminClient
            .from('t_pool_revenue')
            .delete()
            .eq('pool_id', poolId)
        if (revDelErr) throw revDelErr

        const { error: dedDelErr } = await adminClient
            .from('t_pool_deduction')
            .delete()
            .eq('pool_id', poolId)
        if (dedDelErr) throw dedDelErr

        const { error: poolDelErr } = await adminClient
            .from('t_pool')
            .delete()
            .eq('id', poolId)
        if (poolDelErr) throw poolDelErr

        revalidatePath('/pool')
        revalidatePath('/assessment')
        revalidatePath('/reports')

        return { success: true }
    } catch (error: any) {
        console.error('deletePoolAction error:', error)
        return {
            success: false,
            error: error.message || 'Gagal menghapus pool'
        }
    }
}

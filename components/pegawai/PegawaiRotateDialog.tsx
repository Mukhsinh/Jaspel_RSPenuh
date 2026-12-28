'use client'

import { useState, useEffect } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import {
  rotateEmployeeUnitAction,
  rotateEmployeeWithSplitAction,
  addPeriodAssignmentAction,
  deletePeriodAssignmentAction
} from '@/app/(authenticated)/pegawai/actions'
import { toast } from 'sonner'
import { ArrowRightLeft, Building2, Loader2, User, Split, Trash2, Info, Briefcase } from 'lucide-react'
import type { Pegawai } from '@/lib/types/database.types'

interface PegawaiRotateDialogProps {
  open: boolean
  onClose: () => void
  onSuccess: () => void
  pegawai: Pegawai | null
  period: string
  periodName: string
  units: Array<{ id: string; name: string }>
}

type RotationMode = 'full' | 'split_mutation' | 'add_secondary' | 'concurrent_full'

export function PegawaiRotateDialog({
  open,
  onClose,
  onSuccess,
  pegawai,
  period,
  periodName,
  units
}: PegawaiRotateDialogProps) {
  const [mode, setMode] = useState<RotationMode>('full')
  const [selectedUnitId, setSelectedUnitId] = useState<string>('')
  const [secondaryPercentage, setSecondaryPercentage] = useState<number>(50)
  const [notes, setNotes] = useState<string>('')
  const [loading, setLoading] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)

  useEffect(() => {
    if (open) {
      setMode('full')
      setSelectedUnitId('')
      setSecondaryPercentage(50)
      setNotes('')
    }
  }, [open, pegawai?.id])

  if (!pegawai) return null

  const currentUnitName = pegawai.m_units?.name || 'Belum ada unit'
  const existingSecondary = pegawai.secondary_assignments || []
  const primaryRemainderPct = Math.max(1, Number((100 - secondaryPercentage).toFixed(2)))
  const targetUnitName = units.find(u => u.id === selectedUnitId)?.name || 'Unit Tujuan'

  const handleSubmit = async () => {
    if (!selectedUnitId) {
      toast.error('Pilih unit kerja tujuan terlebih dahulu')
      return
    }

    if (selectedUnitId === pegawai.unit_id) {
      toast.error('Unit tujuan tidak boleh sama dengan unit utama saat ini')
      return
    }

    if ((mode === 'split_mutation' || mode === 'add_secondary') && (isNaN(secondaryPercentage) || secondaryPercentage <= 0 || secondaryPercentage >= 100)) {
      toast.error('Persentase durasi tidak penuh harus di antara 1% hingga 99%')
      return
    }

    if (mode === 'concurrent_full' && (isNaN(secondaryPercentage) || secondaryPercentage <= 0 || secondaryPercentage > 100)) {
      toast.error('Persentase rangkap jabatan harus di antara 1% hingga 100%')
      return
    }

    let confirmMsg = ''
    if (mode === 'full') {
      confirmMsg = `Konfirmasi Pemindahan/Rotasi Penuh (100%):\n\nPindahkan pegawai "${pegawai.full_name}" dari unit "${currentUnitName}" ke "${targetUnitName}" untuk periode ${periodName}?\n\nPerubahan ini hanya berlaku untuk periode ${periodName} dan periode ke depan.`
    } else if (mode === 'split_mutation') {
      confirmMsg = `Konfirmasi Mutasi Tengah Bulan (Durasi Tidak Penuh):\n\nPegawai "${pegawai.full_name}" pada periode ${periodName} akan muncul di 2 unit:\n• Unit Baru (Utama): ${targetUnitName} (${primaryRemainderPct}%)\n• Unit Lama (Tambahan): ${currentUnitName} (${secondaryPercentage}%)\n\nBulan berikutnya otomatis 100% di ${targetUnitName}. Lanjutkan?`
    } else if (mode === 'add_secondary') {
      confirmMsg = `Konfirmasi Tambah Unit Ganda (Durasi Tidak Penuh):\n\nTambahkan unit "${targetUnitName}" (${secondaryPercentage}%) untuk "${pegawai.full_name}" pada periode ${periodName}?\nUnit utama tetap "${currentUnitName}" (sisa durasi ${primaryRemainderPct}%).`
    } else {
      confirmMsg = `Konfirmasi Rangkap Jabatan Penuh:\n\nPegawai "${pegawai.full_name}" pada periode ${periodName} (dan bulan berikutnya) akan aktif penuh di 2 unit:\n• Unit Utama: ${currentUnitName} (100%)\n• Unit Rangkap: ${targetUnitName} (${secondaryPercentage}%)\n\nLanjutkan?`
    }

    if (!window.confirm(confirmMsg)) return

    setLoading(true)
    try {
      let result: { success: boolean; error?: string }

      if (mode === 'full') {
        result = await rotateEmployeeUnitAction(period, pegawai.id, selectedUnitId)
      } else if (mode === 'split_mutation') {
        result = await rotateEmployeeWithSplitAction(
          period,
          pegawai.id,
          selectedUnitId,
          secondaryPercentage,
          notes || undefined
        )
      } else if (mode === 'add_secondary') {
        result = await addPeriodAssignmentAction(
          period,
          pegawai.id,
          selectedUnitId,
          secondaryPercentage,
          notes || undefined,
          'secondary'
        )
      } else {
        result = await addPeriodAssignmentAction(
          period,
          pegawai.id,
          selectedUnitId,
          secondaryPercentage,
          notes || `Rangkap jabatan penuh (${currentUnitName} + ${targetUnitName})`,
          'concurrent'
        )
      }

      if (result.success) {
        if (mode === 'full') {
          toast.success(`Berhasil memindahkan ${pegawai.full_name} ke ${targetUnitName}`)
        } else if (mode === 'split_mutation') {
          toast.success(`Mutasi tengah bulan berhasil: ${pegawai.full_name} kini aktif di ${currentUnitName} (${secondaryPercentage}%) & ${targetUnitName} (${primaryRemainderPct}%)`)
        } else if (mode === 'add_secondary') {
          toast.success(`Unit tambahan ${targetUnitName} (${secondaryPercentage}%) berhasil ditambahkan untuk ${pegawai.full_name}`)
        } else {
          toast.success(`Rangkap jabatan penuh berhasil: ${pegawai.full_name} kini aktif di ${currentUnitName} (100%) & ${targetUnitName} (${secondaryPercentage}%)`)
        }
        onSuccess()
        onClose()
      } else {
        toast.error(result.error || 'Gagal memproses perubahan unit kerja')
      }
    } catch (err: any) {
      toast.error(err.message || 'Terjadi kesalahan sistem')
    } finally {
      setLoading(false)
    }
  }

  const handleDeleteAssignment = async (assignmentId: string, unitName: string) => {
    if (!window.confirm(`Hapus penugasan unit tambahan "${unitName}" untuk ${pegawai.full_name} pada periode ${periodName}?`)) {
      return
    }
    setDeletingId(assignmentId)
    try {
      const res = await deletePeriodAssignmentAction(assignmentId)
      if (res.success) {
        toast.success(`Penugasan unit tambahan ${unitName} berhasil dihapus`)
        onSuccess()
      } else {
        toast.error(res.error || 'Gagal menghapus penugasan')
      }
    } catch (err: any) {
      toast.error(err.message || 'Terjadi kesalahan sistem')
    } finally {
      setDeletingId(null)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-indigo-700">
            <ArrowRightLeft className="w-5 h-5" />
            Rotasi / Mutasi &amp; Penugasan Unit Ganda
          </DialogTitle>
          <DialogDescription>
            Atur pemindahan unit kerja atau penugasan 2 unit (Durasi Tidak Penuh) pada periode <strong className="text-slate-800">{periodName}</strong>.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {/* Employee Info Box */}
          <div className="p-3 bg-slate-50 border rounded-lg space-y-1.5 text-sm">
            <div className="flex items-center gap-2 text-slate-800 font-semibold">
              <User className="w-4 h-4 text-slate-500" />
              {pegawai.full_name} ({pegawai.employee_code || '-'})
            </div>
            <div className="flex items-center gap-2 text-slate-600 text-xs pl-6">
              <Building2 className="w-3.5 h-3.5 text-slate-400" />
              Unit Utama Saat Ini: <strong className="text-slate-800">{currentUnitName}</strong>
            </div>

            {existingSecondary.length > 0 && (
              <div className="pt-2 mt-2 border-t border-slate-200 space-y-1.5">
                <div className="text-xs font-semibold text-purple-800 flex items-center gap-1.5">
                  <Split className="w-3.5 h-3.5" />
                  Unit Tambahan Aktif ({periodName}):
                </div>
                {existingSecondary.map(sec => {
                  const isConc = sec.assignment_type === 'concurrent'
                  return (
                  <div key={sec.id} className={`flex items-center justify-between border rounded px-2.5 py-1.5 text-xs ${isConc ? 'bg-emerald-50 border-emerald-200' : 'bg-purple-50 border-purple-200'}`}>
                    <div>
                      <span className={`font-semibold ${isConc ? 'text-emerald-900' : 'text-purple-900'}`}>{sec.unit_name}</span>
                      <Badge variant="outline" className={`ml-2 bg-white text-[10px] py-0 ${isConc ? 'text-emerald-800 border-emerald-300' : 'text-purple-800 border-purple-300'}`}>
                        {isConc ? `Rangkap ${sec.partial_duration_percentage}%` : `Durasi ${sec.partial_duration_percentage}%`}
                      </Badge>
                      {sec.notes && <div className={`text-[11px] mt-0.5 ${isConc ? 'text-emerald-700' : 'text-purple-700'}`}>{sec.notes}</div>}
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-red-600 hover:text-red-700 hover:bg-red-50"
                      disabled={deletingId === sec.id}
                      onClick={() => handleDeleteAssignment(sec.id, sec.unit_name)}
                      title="Hapus unit tambahan"
                    >
                      {deletingId === sec.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                    </Button>
                  </div>
                  )
                })}
              </div>
            )}
          </div>

          {/* Mode Selector */}
          <div className="space-y-2">
            <Label className="text-xs font-semibold text-slate-700">Jenis Pengaturan Unit</Label>
            <div className="grid grid-cols-1 gap-2">
              <button
                type="button"
                onClick={() => setMode('full')}
                className={`text-left p-2.5 rounded-lg border text-xs transition-all ${
                  mode === 'full'
                    ? 'border-indigo-500 bg-indigo-50/80 ring-1 ring-indigo-500'
                    : 'border-slate-200 hover:bg-slate-50'
                }`}
              >
                <div className="font-semibold text-slate-900">1. Mutasi Penuh (100% di Unit Baru)</div>
                <div className="text-slate-500 mt-0.5">Pindahkan pegawai sepenuhnya ke unit tujuan sejak awal periode ini.</div>
              </button>

              <button
                type="button"
                onClick={() => setMode('split_mutation')}
                className={`text-left p-2.5 rounded-lg border text-xs transition-all ${
                  mode === 'split_mutation'
                    ? 'border-purple-500 bg-purple-50/80 ring-1 ring-purple-500'
                    : 'border-slate-200 hover:bg-slate-50'
                }`}
              >
                <div className="font-semibold text-purple-900 flex items-center gap-1.5">
                  <Split className="w-3.5 h-3.5" />
                  2. Mutasi Tengah Bulan — Durasi Tidak Penuh (Muncul di 2 Unit)
                </div>
                <div className="text-slate-600 mt-0.5">
                  Pindahkan unit utama ke unit baru, sekaligus tampilkan pegawai di unit lama khusus periode ini (misal 50% unit lama &amp; 50% unit baru).
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMode('add_secondary')
                  if (secondaryPercentage >= 100) setSecondaryPercentage(50)
                }}
                className={`text-left p-2.5 rounded-lg border text-xs transition-all ${
                  mode === 'add_secondary'
                    ? 'border-blue-500 bg-blue-50/80 ring-1 ring-blue-500'
                    : 'border-slate-200 hover:bg-slate-50'
                }`}
              >
                <div className="font-semibold text-blue-900">3. Tambah Unit Tambahan Saja (Durasi Tidak Penuh ≤ 100%)</div>
                <div className="text-slate-600 mt-0.5">
                  Pertahankan unit utama saat ini, lalu tambahkan unit kedua untuk Durasi Tidak Penuh di periode ini (total lintas unit maksimal 100%).
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMode('concurrent_full')
                  setSecondaryPercentage(100)
                }}
                className={`text-left p-2.5 rounded-lg border text-xs transition-all ${
                  mode === 'concurrent_full'
                    ? 'border-emerald-500 bg-emerald-50/80 ring-1 ring-emerald-500'
                    : 'border-slate-200 hover:bg-slate-50'
                }`}
              >
                <div className="font-semibold text-emerald-900 flex items-center gap-1.5">
                  <Briefcase className="w-3.5 h-3.5" />
                  4. Rangkap Jabatan Penuh (100% di Kedua Unit, mis. Direktur + Medis)
                </div>
                <div className="text-slate-600 mt-0.5">
                  Unit utama tetap 100% penuh dan unit rangkap dapat dinilai hingga 100% penuh. Otomatis terbawa ke periode bulan berikutnya.
                </div>
              </button>
            </div>
          </div>

          {/* Target Unit Selection */}
          <div className="space-y-2">
            <Label htmlFor="new-unit">
              {mode === 'concurrent_full'
                ? 'Pilih Unit Kerja Rangkap'
                : mode === 'add_secondary'
                  ? 'Pilih Unit Kerja Tambahan'
                  : 'Pilih Unit Kerja Tujuan (Baru)'}
            </Label>
            <Select value={selectedUnitId} onValueChange={setSelectedUnitId}>
              <SelectTrigger id="new-unit" className="w-full">
                <SelectValue placeholder="Pilih unit kerja..." />
              </SelectTrigger>
              <SelectContent>
                {units
                  .filter(u => u.id !== pegawai.unit_id)
                  .map(unit => (
                    <SelectItem key={unit.id} value={unit.id}>
                      {unit.name}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </div>

          {/* Partial Duration / Concurrent Percentage Config */}
          {mode !== 'full' && (
            <div className={`p-3 border rounded-lg space-y-3 ${mode === 'concurrent_full' ? 'bg-emerald-50/60 border-emerald-200' : 'bg-purple-50/60 border-purple-200'}`}>
              <div className="space-y-1.5">
                <Label htmlFor="split-pct" className={`text-xs font-semibold ${mode === 'concurrent_full' ? 'text-emerald-950' : 'text-purple-950'}`}>
                  {mode === 'split_mutation'
                    ? `Persentase Durasi di Unit Lama (${currentUnitName})`
                    : mode === 'concurrent_full'
                      ? `Persentase di Unit Rangkap (${selectedUnitId ? targetUnitName : '...'})`
                      : `Persentase Durasi di Unit Tambahan (${selectedUnitId ? targetUnitName : '...'})`}
                </Label>
                <div className="flex items-center gap-2">
                  <div className="relative w-24">
                    <Input
                      id="split-pct"
                      type="number"
                      min={1}
                      max={mode === 'concurrent_full' ? 100 : 99}
                      step="any"
                      value={secondaryPercentage}
                      onChange={(e) => {
                        const maxVal = mode === 'concurrent_full' ? 100 : 99
                        const v = parseFloat(e.target.value)
                        setSecondaryPercentage(isNaN(v) ? 0 : Math.max(0, Math.min(maxVal, v)))
                      }}
                      className="pr-6 text-center font-bold bg-white"
                    />
                    <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-500">%</span>
                  </div>
                  <div className="flex gap-1">
                    {(mode === 'concurrent_full' ? [50, 75, 100] : [25, 50, 75]).map(preset => (
                      <Button
                        key={preset}
                        type="button"
                        size="sm"
                        variant={secondaryPercentage === preset ? 'default' : 'outline'}
                        className="h-8 px-2.5 text-xs"
                        onClick={() => setSecondaryPercentage(preset)}
                      >
                        {preset}%
                      </Button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Live Split Summary Preview */}
              <div className={`bg-white border rounded p-2.5 text-xs space-y-1 ${mode === 'concurrent_full' ? 'border-emerald-200' : 'border-purple-200'}`}>
                <div className="font-semibold text-slate-700 flex items-center gap-1.5">
                  <Info className={`w-3.5 h-3.5 ${mode === 'concurrent_full' ? 'text-emerald-600' : 'text-purple-600'}`} />
                  {mode === 'concurrent_full'
                    ? `Ringkasan Rangkap Jabatan (${periodName} & seterusnya):`
                    : `Ringkasan Pembagian Durasi (${periodName}):`}
                </div>
                {mode === 'concurrent_full' ? (
                  <ul className="pl-5 list-disc space-y-0.5 text-slate-700">
                    <li><strong>{currentUnitName}</strong> (Unit Utama): <strong>100% (Penuh)</strong></li>
                    <li><strong>{selectedUnitId ? targetUnitName : 'Unit Rangkap'}</strong> (Unit Rangkap): <strong>{secondaryPercentage}% {secondaryPercentage === 100 ? '(Penuh)' : ''}</strong></li>
                  </ul>
                ) : mode === 'split_mutation' ? (
                  <ul className="pl-5 list-disc space-y-0.5 text-slate-700">
                    <li><strong>{currentUnitName}</strong> (Unit Lama / Tambahan): <strong>{secondaryPercentage}%</strong></li>
                    <li><strong>{selectedUnitId ? targetUnitName : 'Unit Baru'}</strong> (Unit Baru / Utama): <strong>{primaryRemainderPct}%</strong></li>
                  </ul>
                ) : (
                  <ul className="pl-5 list-disc space-y-0.5 text-slate-700">
                    <li><strong>{currentUnitName}</strong> (Unit Utama): <strong>{primaryRemainderPct}%</strong></li>
                    <li><strong>{selectedUnitId ? targetUnitName : 'Unit Tambahan'}</strong> (Unit Tambahan): <strong>{secondaryPercentage}%</strong></li>
                  </ul>
                )}
                <div className="text-[11px] text-slate-500 pt-1">
                  {mode === 'concurrent_full'
                    ? 'Tidak dibatasi total 100%. Otomatis ikut disalin saat membuka periode bulan berikutnya sampai dihapus.'
                    : `Total: ${Number((secondaryPercentage + primaryRemainderPct).toFixed(2))}% (dapat disesuaikan di Form Penilaian KPI masing-masing unit, maksimal total 100%).`}
                </div>
              </div>

              <div className="space-y-1">
                <Label htmlFor="split-notes" className="text-xs text-slate-700">Catatan (Opsional)</Label>
                <Input
                  id="split-notes"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={mode === 'concurrent_full' ? 'Misal: Direktur merangkap Dokter Medis' : 'Misal: Mutasi per tanggal 15'}
                  className="h-8 text-xs bg-white"
                />
              </div>
            </div>
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" onClick={onClose} disabled={loading}>
            Batal
          </Button>
          <Button
            onClick={handleSubmit}
            disabled={loading || !selectedUnitId}
            className="bg-indigo-600 hover:bg-indigo-700 text-white"
          >
            {loading && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
            {mode === 'full'
              ? 'Konfirmasi Mutasi Penuh'
              : mode === 'split_mutation'
                ? 'Simpan Mutasi 2 Unit'
                : mode === 'concurrent_full'
                  ? 'Simpan Rangkap Jabatan Penuh'
                  : 'Simpan Unit Tambahan'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

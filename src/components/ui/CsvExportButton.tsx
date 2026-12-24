import type { RefObject } from 'react'
import { getSelectedOutlet } from '@/services/api/outlets'
import { useOptionalI18n } from '@/i18n'
import { csvFileName, downloadCsv, tablesToRows } from '@/lib/csv'
import { Button } from './Button'

/**
 * Downloads the table(s) inside `target` as CSV, exactly as shown (current
 * filter/sort). File: "<name>_<outlet>_<date>.csv".
 */
export function CsvExportButton({
  target,
  name,
  disabled,
}: {
  target: RefObject<HTMLElement | null>
  name: string
  disabled?: boolean
}) {
  const i18n = useOptionalI18n()
  const lang = i18n?.lang ?? 'id'
  const label = i18n?.t('common.exportCsv') ?? 'Export CSV'
  return (
    <Button
      type="button"
      variant="ghost"
      className="csv-export"
      title={label}
      disabled={disabled}
      onClick={() => {
        if (!target.current) return
        const rows = tablesToRows(target.current, lang)
        if (rows.length) downloadCsv(csvFileName(name, getSelectedOutlet()?.name), rows)
      }}
    >
      ⬇️ CSV
    </Button>
  )
}

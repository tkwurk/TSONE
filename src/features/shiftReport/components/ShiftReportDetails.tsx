import type { ReactNode } from 'react'
import { Badge, Button, DataTable, Stats } from '@/components/ui'
import { useI18n } from '@/i18n'
import { fmtDateTime } from '@/lib/dates'
import { openWhatsAppWithMessage } from '@/lib/whatsapp'
import type { ShiftKitchenMismatch, ShiftReportSummary } from '../api'

type KitchenRow = ShiftKitchenMismatch & Record<string, unknown>

/**
 * One saved shift report: cash figures, receiver, kitchen lines, notes and a
 * WhatsApp handover statement. All figures are as saved by the server. With `kitchenDetails`
 * every kitchen line is listed; otherwise only the mismatches.
 */
export function ShiftReportDetails({
  report,
  actions,
}: {
  report: ShiftReportSummary
  actions?: ReactNode
}) {
  const { t, fmtMoney, fmtNum } = useI18n()
  const signed = (n: number) => `${n > 0 ? '+' : ''}${fmtNum(n)}`
  const kitchenRows = (report.kitchenDetails ?? report.kitchenMismatches) as KitchenRow[]

  /** Handover statement: cash handed over to whom, then every kitchen count confirmed. */
  const handoverText = () => {
    const fill = (key: string, vars: Record<string, string>) =>
      Object.entries(vars).reduce((s, [k, v]) => s.split(`{${k}}`).join(v), t(key))
    const lines = [
      `📋 *${t('shift.waTitle')} – ${report.outlet}*`,
      `🕒 ${fmtDateTime(report.submittedAt)} · ${t('shift.businessDate')} ${report.businessDate}`,
      '',
      `✅ ${fill('shift.waCash', { from: `*${report.submittedBy}*`, amount: `*${fmtMoney(report.countedCash)}*`, to: `*${report.handedTo}*` })}`,
      `${t('shift.expectedCash')}: ${fmtMoney(report.expectedCash)}`,
      `${t('shift.variance')}: ${fmtMoney(report.cashVariance)}`,
      '',
    ]
    if (kitchenRows.length) {
      lines.push(`✅ ${t('shift.waKitchen')}`)
      for (const m of kitchenRows) {
        lines.push(m.diff === 0
          ? `• ${m.name}: ${fmtNum(m.actual)}`
          : `• ${m.name}: ${fmtNum(m.actual)} (${t('shift.waSystem')} ${fmtNum(m.system)}, ${signed(m.diff)})`)
      }
    } else {
      lines.push(report.kitchenItems ? `✅ ${t('shift.kitchenAllCorrect')} (${report.kitchenItems})` : t('shift.noKitchen'))
    }
    if (report.notes) lines.push('', `📝 ${t('shift.notes')}: ${report.notes}`)
    lines.push('', `${t('shift.waReport')} ${report.reportId}`)
    return lines.join('\n')
  }

  return (
    <div className="shift__details">
      <p className="muted">
        {report.outlet} · {t('shift.businessDate')} {report.businessDate} · {report.submittedBy} · {fmtDateTime(report.submittedAt)}
      </p>
      <Stats
        items={[
          { label: t('shift.expectedCash'), value: fmtMoney(report.expectedCash) },
          { label: t('shift.countedCash'), value: fmtMoney(report.countedCash) },
          { label: t('shift.variance'), value: fmtMoney(report.cashVariance), tone: report.cashVariance === 0 ? 'ok' : 'bad' },
          { label: t('shift.handedTo'), value: report.handedTo },
        ]}
      />
      <h4>👨‍🍳 {t('shift.kitchen')}</h4>
      {kitchenRows.length ? (
        <>
          {!report.kitchenMismatches.length && <p className="muted">{t('shift.kitchenAllCorrect')}</p>}
          <DataTable<KitchenRow>
            exportName="shift-kitchen-count"
            columns={[
              { key: 'name', label: t('shift.item') },
              { key: 'system', label: t('shift.system'), align: 'right', render: (m) => fmtNum(m.system) },
              { key: 'actual', label: t('shift.actual'), align: 'right', render: (m) => fmtNum(m.actual) },
              {
                key: 'diff',
                label: t('shift.diff'),
                align: 'right',
                render: (m) => (m.diff === 0 ? <Badge tone="ok">✓</Badge> : <Badge tone="bad">{signed(m.diff)}</Badge>),
              },
            ]}
            rows={kitchenRows}
            rowKey={(m) => String(m.productCode)}
          />
        </>
      ) : (
        <p className="muted">
          {report.kitchenItems ? `${t('shift.kitchenAllCorrect')} (${report.kitchenItems})` : t('shift.noKitchen')}
        </p>
      )}
      {report.notes && (
        <p>
          <strong>{t('shift.notes')}:</strong> {report.notes}
        </p>
      )}
      <p className="muted">{report.reportId}</p>
      <div className="actions">
        <Button onClick={() => openWhatsAppWithMessage(handoverText())}>📲 WhatsApp</Button>
        {actions}
      </div>
    </div>
  )
}

import type { ReactNode } from 'react'
import { Badge, Button, DataTable, Stats } from '@/components/ui'
import { useI18n } from '@/i18n'
import { currencyOf } from '@/lib/currency'
import { fmtDateTime } from '@/lib/dates'
import { openWhatsAppWithMessage } from '@/lib/whatsapp'
import { cashOf, type ShiftKitchenMismatch, type ShiftReportSummary } from '../api'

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

  const cash = cashOf(report)
  /** " (USD)" after a label when more than one currency was counted. */
  const inCode = (currency: string) => (cash.length > 1 ? ` (${currencyOf(currency).code})` : '')

  /** Handover statement: cash handed over to whom, then every kitchen count confirmed. */
  const handoverText = () => {
    const fill = (key: string, vars: Record<string, string>) =>
      Object.entries(vars).reduce((s, [k, v]) => s.split(`{${k}}`).join(v), t(key))
    const lines = [
      `📋 *${t('shift.waTitle')} – ${report.outlet}*`,
      `🕒 ${fmtDateTime(report.submittedAt)} · ${t('shift.businessDate')} ${report.businessDate}`,
      '',
      `✅ ${fill('shift.waCash', { from: `*${report.submittedBy}*`, amount: `*${cash.map((c) => fmtMoney(c.countedCash, c.currency)).join(' + ')}*`, to: `*${report.handedTo}*` })}`,
      ...cash.flatMap((c) => [
        `${t('shift.expectedCash')}${inCode(c.currency)}: ${fmtMoney(c.expectedCash, c.currency)}`,
        `${t('shift.variance')}${inCode(c.currency)}: ${fmtMoney(c.cashVariance, c.currency)}`,
      ]),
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
          ...cash.flatMap((c) => [
            { label: t('shift.expectedCash') + inCode(c.currency), value: fmtMoney(c.expectedCash, c.currency) },
            { label: t('shift.countedCash') + inCode(c.currency), value: fmtMoney(c.countedCash, c.currency) },
            {
              label: t('shift.variance') + inCode(c.currency),
              value: fmtMoney(c.cashVariance, c.currency),
              tone: c.cashVariance === 0 ? ('ok' as const) : ('bad' as const),
            },
          ]),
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

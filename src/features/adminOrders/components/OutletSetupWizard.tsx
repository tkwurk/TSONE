import { useState } from 'react'
import type { AuthContext } from '@/services/api'
import { Button, Field, FormRow, Notice, Panel, Select, TextInput } from '@/components/ui'
import { useI18n } from '@/i18n'
import { CURRENCY_CODES } from '@/lib/currency'
import {
  createOutletSpreadsheet,
  type AccountType,
  type OutletSetupAnswers,
  type OutletSetupMethod,
  type OutletSetupResult,
  type PaymentModule,
} from '../api'

const STEPS = ['outlet', 'admin', 'payments', 'accounts', 'options', 'review'] as const
type Step = (typeof STEPS)[number]

const MODULES: PaymentModule[] = ['selling', 'deposit', 'purchasing', 'localpurchasing', 'investment']
const ACCOUNT_TYPES: AccountType[] = ['Deposit', 'Expense', 'Investment']

const DEFAULT_METHODS: OutletSetupMethod[] = [
  { name: 'Cash', modules: ['selling', 'purchasing', 'localpurchasing', 'investment'], openDrawer: true, autoDeposit: false },
  { name: 'QRIS', modules: ['selling'], openDrawer: false, autoDeposit: true },
  { name: 'Cash Deposit', modules: ['deposit'], openDrawer: false, autoDeposit: false },
]

type Accounts = Record<AccountType, string[]>
// "Discount" is the expense account checkout records discounts against.
const DEFAULT_ACCOUNTS: Accounts = { Deposit: [''], Expense: ['Discount'], Investment: [] }

/** Zones nearest to where we trade first, then every zone the browser knows. */
const COMMON_ZONES = [
  'Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura', 'Asia/Karachi', 'Asia/Singapore',
  'Asia/Kuala_Lumpur', 'Asia/Bangkok', 'Asia/Manila', 'Asia/Dubai', 'Asia/Riyadh',
]
const ALL_ZONES = Intl.supportedValuesOf('timeZone').filter((z) => z.includes('/') && !COMMON_ZONES.includes(z))

/** "Asia/Karachi (GMT+5)" */
function zoneLabel(zone: string): string {
  const offset = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' })
    .formatToParts(new Date())
    .find((p) => p.type === 'timeZoneName')?.value
  return `${zone.replaceAll('_', ' ')} (${offset})`
}

const newRequestId = () => `outlet-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`

/** Admin ▸ New outlet: asks everything needed and creates the outlet's spreadsheet. */
export function OutletSetupWizard({ auth }: { auth: AuthContext }) {
  const { t, lang } = useI18n()
  const [step, setStep] = useState<Step>('outlet')
  const [outlet, setOutlet] = useState('')
  const [title, setTitle] = useState('')
  // No defaults: these cannot be changed later, so the admin has to choose them.
  const [currency, setCurrency] = useState('')
  const [timeZone, setTimeZone] = useState('')
  const [admin, setAdmin] = useState({ personId: '', displayName: '', pin: '', pin2: '', email: '' })
  const [methods, setMethods] = useState<OutletSetupMethod[]>(DEFAULT_METHODS)
  const [accounts, setAccounts] = useState<Accounts>(DEFAULT_ACCOUNTS)
  const [attendance, setAttendance] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<OutletSetupResult | null>(null)
  // One ID per set of answers: a retry after a network error reuses it, so the sheet is created once.
  const [requestId, setRequestId] = useState(newRequestId)

  const code = outlet.trim().toUpperCase()
  const sheetName = title.trim() || `TS ${code}`
  const currencyNames = new Intl.DisplayNames(lang, { type: 'currency' })
  const idx = STEPS.indexOf(step)

  const answers = (): OutletSetupAnswers => ({
    outlet: code,
    title: sheetName,
    currency,
    timeZone,
    admin: { personId: admin.personId.trim(), displayName: admin.displayName.trim(), pin: admin.pin, email: admin.email.trim() },
    paymentMethods: methods.map((m) => ({ ...m, name: m.name.trim() })).filter((m) => m.name),
    accounts: ACCOUNT_TYPES.flatMap((type) => accounts[type].map((name) => ({ name: name.trim(), type })).filter((a) => a.name)),
    attendance,
  })

  // Only checks that the form is filled in; the server validates the answers.
  const ready: Record<Step, boolean> = {
    outlet: code.length >= 2 && !!currency && !!timeZone,
    admin: admin.personId.trim().length >= 2 && admin.pin.length >= 4 && admin.pin === admin.pin2,
    payments: methods.some((m) => m.name.trim() && m.modules.includes('selling')),
    accounts: accounts.Deposit.some((a) => a.trim()),
    options: true,
    review: !busy,
  }

  const edit = <T,>(fn: (v: T) => void) => (v: T) => {
    fn(v)
    setRequestId(newRequestId())
    setError('')
  }
  const setMethod = edit((p: { i: number; patch: Partial<OutletSetupMethod> }) =>
    setMethods((list) => list.map((m, j) => (j === p.i ? { ...m, ...p.patch } : m))),
  )
  const toggleModule = (i: number, mod: PaymentModule) => {
    const m = methods[i]
    setMethod({ i, patch: { modules: m.modules.includes(mod) ? m.modules.filter((x) => x !== mod) : [...m.modules, mod] } })
  }
  const setAccount = edit((p: { type: AccountType; list: string[] }) => setAccounts((a) => ({ ...a, [p.type]: p.list })))

  const create = async () => {
    setBusy(true)
    setError('')
    const r = await createOutletSpreadsheet(answers(), requestId, auth)
    setBusy(false)
    if (r.success && r.data) setResult(r.data)
    else setError(r.error || t('setup.failed'))
  }

  const restart = () => {
    setResult(null)
    setStep('outlet')
    setOutlet('')
    setTitle('')
    setCurrency('')
    setTimeZone('')
    setAdmin({ personId: '', displayName: '', pin: '', pin2: '', email: '' })
    setMethods(DEFAULT_METHODS)
    setAccounts(DEFAULT_ACCOUNTS)
    setAttendance(false)
    setRequestId(newRequestId())
  }

  if (result) {
    return (
      <Panel title={`✅ ${t('setup.doneTitle')} ${result.outlet}`}>
        <p>
          <a href={result.spreadsheetUrl} target="_blank" rel="noreferrer">
            📄 {sheetName}
          </a>
        </p>
        {result.currency === currency && result.timeZone === timeZone ? (
          <p>
            {t('setup.currency')}: <b>{result.currency}</b> · {t('setup.timeZone')}: <b>{result.timeZone}</b>
          </p>
        ) : (
          <Notice tone="error">{t('setup.settingsNotSaved')}</Notice>
        )}
        <p className="muted">
          {t('setup.tabsCreated')}: {result.tabs.join(', ')}
        </p>
        <h4>{t('setup.nextSteps')}</h4>
        <ol>
          <li>{t('setup.next1')}</li>
          <li>{t('setup.next2').replace('{outlet}', result.outlet).replace('{zone}', timeZone)}</li>
          <li>{t('setup.next3')}</li>
          <li>{t('setup.next4').replace('{outlet}', result.outlet)}</li>
          <li>{t('setup.next5').replace('{user}', result.adminUsername).replace('{outlet}', result.outlet)}</li>
        </ol>
        <Button variant="ghost" onClick={restart}>
          ➕ {t('setup.another')}
        </Button>
      </Panel>
    )
  }

  return (
    <Panel title={`🏪 ${t('setup.title')}`}>
      <p className="muted">
        {t('setup.step')} {idx + 1}/{STEPS.length}: {t(`setup.s.${step}`)}
      </p>
      {error && <Notice tone="error">{error}</Notice>}

      {step === 'outlet' && (
        <>
          <p className="muted">{t('setup.outletHelp')}</p>
          <FormRow>
            <Field label={t('setup.outletCode')}>
              <TextInput value={outlet} maxLength={20} placeholder="AA1" onChange={(e) => edit(setOutlet)(e.target.value.replace(/[^A-Za-z0-9_-]/g, ''))} />
            </Field>
            <Field label={t('setup.sheetName')}>
              <TextInput value={title} maxLength={100} placeholder={`TS ${code || 'AA1'}`} onChange={(e) => edit(setTitle)(e.target.value)} />
            </Field>
            <Field label={t('setup.currency')}>
              <Select value={currency} onChange={(e) => edit(setCurrency)(e.target.value)}>
                <option value="">{t('setup.currencyChoose')}</option>
                {CURRENCY_CODES.map((c) => (
                  <option key={c} value={c}>
                    {c} — {currencyNames.of(c)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t('setup.timeZone')}>
              <Select value={timeZone} onChange={(e) => edit(setTimeZone)(e.target.value)}>
                <option value="">{t('setup.currencyChoose')}</option>
                {[COMMON_ZONES, ALL_ZONES].map((zones, i) => (
                  <optgroup key={i} label={i ? t('common.all') : '★'}>
                    {zones.map((z) => (
                      <option key={z} value={z}>
                        {zoneLabel(z)}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </Select>
            </Field>
          </FormRow>
          <Notice tone="warn">{t('setup.settingsFixed')}</Notice>
        </>
      )}

      {step === 'admin' && (
        <>
          <p className="muted">{t('setup.adminHelp')}</p>
          <FormRow>
            <Field label={t('setup.username')}>
              <TextInput value={admin.personId} maxLength={40} onChange={(e) => edit(setAdmin)({ ...admin, personId: e.target.value.replace(/[^A-Za-z0-9._-]/g, '') })} />
            </Field>
            <Field label={t('setup.displayName')}>
              <TextInput value={admin.displayName} onChange={(e) => edit(setAdmin)({ ...admin, displayName: e.target.value })} />
            </Field>
            <Field label={t('setup.email')}>
              <TextInput type="email" value={admin.email} onChange={(e) => edit(setAdmin)({ ...admin, email: e.target.value })} />
            </Field>
          </FormRow>
          <FormRow>
            <Field label={t('setup.pin')}>
              <TextInput type="password" inputMode="numeric" placeholder="4–8" value={admin.pin} onChange={(e) => edit(setAdmin)({ ...admin, pin: e.target.value.replace(/\D/g, '').slice(0, 8) })} />
            </Field>
            <Field label={t('setup.pin2')}>
              <TextInput type="password" inputMode="numeric" value={admin.pin2} onChange={(e) => edit(setAdmin)({ ...admin, pin2: e.target.value.replace(/\D/g, '').slice(0, 8) })} />
            </Field>
          </FormRow>
          {admin.pin2 && admin.pin !== admin.pin2 && <Notice tone="warn">{t('setup.pinMismatch')}</Notice>}
        </>
      )}

      {step === 'payments' && (
        <>
          <p className="muted">{t('setup.paymentsHelp')}</p>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('setup.methodName')}</th>
                  {MODULES.map((m) => (
                    <th key={m}>{t(`setup.mod.${m}`)}</th>
                  ))}
                  <th>{t('setup.openDrawer')}</th>
                  <th>{t('setup.autoDeposit')}</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {methods.map((m, i) => (
                  <tr key={i}>
                    <td>
                      <TextInput value={m.name} onChange={(e) => setMethod({ i, patch: { name: e.target.value } })} />
                    </td>
                    {MODULES.map((mod) => (
                      <td key={mod} style={{ textAlign: 'center' }}>
                        <input type="checkbox" checked={m.modules.includes(mod)} onChange={() => toggleModule(i, mod)} />
                      </td>
                    ))}
                    <td style={{ textAlign: 'center' }}>
                      <input type="checkbox" checked={m.openDrawer} onChange={(e) => setMethod({ i, patch: { openDrawer: e.target.checked } })} />
                    </td>
                    <td style={{ textAlign: 'center' }}>
                      <input type="checkbox" checked={m.autoDeposit} onChange={(e) => setMethod({ i, patch: { autoDeposit: e.target.checked } })} />
                    </td>
                    <td>
                      <Button variant="ghost" onClick={() => edit(setMethods)(methods.filter((_, j) => j !== i))}>
                        🗑️
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Button variant="ghost" onClick={() => edit(setMethods)([...methods, { name: '', modules: ['selling'], openDrawer: false, autoDeposit: false }])}>
            ➕ {t('setup.addMethod')}
          </Button>
          <p className="muted">{t('setup.autoDepositHelp')}</p>
        </>
      )}

      {step === 'accounts' && (
        <>
          <p className="muted">{t('setup.accountsHelp')}</p>
          {ACCOUNT_TYPES.map((type) => (
            <div key={type}>
              <h4>{t(`setup.acc.${type}`)}</h4>
              {accounts[type].map((name, i) => (
                <FormRow key={i}>
                  <TextInput
                    value={name}
                    onChange={(e) => setAccount({ type, list: accounts[type].map((x, j) => (j === i ? e.target.value : x)) })}
                  />
                  <Button variant="ghost" onClick={() => setAccount({ type, list: accounts[type].filter((_, j) => j !== i) })}>
                    🗑️
                  </Button>
                </FormRow>
              ))}
              <Button variant="ghost" onClick={() => setAccount({ type, list: [...accounts[type], ''] })}>
                ➕ {t('setup.addAccount')}
              </Button>
            </div>
          ))}
        </>
      )}

      {step === 'options' && (
        <label className="ui-field" style={{ flexDirection: 'row', alignItems: 'center', gap: '0.5rem' }}>
          <input type="checkbox" checked={attendance} onChange={(e) => edit(setAttendance)(e.target.checked)} />
          {t('setup.attendance')}
        </label>
      )}

      {step === 'review' && (
        <>
          <p className="muted">{t('setup.reviewHelp')}</p>
          <ul>
            <li>
              {t('setup.outletCode')}: <b>{code}</b> · {t('setup.sheetName')}: <b>{sheetName}</b>
            </li>
            <li>
              {t('setup.currency')}: <b>{currency}</b> · {t('setup.timeZone')}: <b>{timeZone && zoneLabel(timeZone)}</b> ({t('setup.settingsFixed')})
            </li>
            <li>
              {t('setup.username')}: <b>{admin.personId}</b> ({t('setup.roleAdmin')})
            </li>
            <li>
              {t('setup.s.payments')}:{' '}
              {answers()
                .paymentMethods.map((m) => `${m.name} [${m.modules.join(', ')}]`)
                .join(' · ')}
            </li>
            {ACCOUNT_TYPES.map((type) => (
              <li key={type}>
                {t(`setup.acc.${type}`)}: {accounts[type].filter((a) => a.trim()).join(', ') || '—'}
              </li>
            ))}
            <li>
              {t('setup.attendance')}: {attendance ? '✔' : '—'}
            </li>
          </ul>
        </>
      )}

      <div className="actions">
        {idx > 0 && (
          <Button variant="ghost" disabled={busy} onClick={() => setStep(STEPS[idx - 1])}>
            ← {t('setup.back')}
          </Button>
        )}
        {step !== 'review' ? (
          <Button disabled={!ready[step]} onClick={() => setStep(STEPS[idx + 1])}>
            {t('setup.next')} →
          </Button>
        ) : (
          <Button disabled={!ready.review} onClick={create}>
            {busy ? t('setup.creating') : `🚀 ${t('setup.create')}`}
          </Button>
        )}
      </div>
    </Panel>
  )
}

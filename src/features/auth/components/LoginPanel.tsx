import { useEffect, useState, type FormEvent } from 'react'
import { getSelectedOutlet, refreshOutlets, useOutlets } from '@/services/api'
import { Button, Notice, Panel } from '@/components/ui'
import { useI18n } from '@/i18n'

/** Operator sign-in form: pick the outlet (its own Sheet + Apps Script), then sign in. */
export function LoginPanel({
  onLogin,
  loading,
  error,
  expired = false,
}: {
  onLogin: (username: string, password: string, outletName: string) => void
  loading: boolean
  error: string | null
  /** The previous session ran out: explain why the login screen is showing. */
  expired?: boolean
}) {
  const { t } = useI18n()
  // Built-in outlets show at once; outlets registered by an admin are added when the registry loads.
  const outlets = useOutlets()
  useEffect(() => {
    refreshOutlets()
  }, [])
  const configured = outlets.length > 0
  const [outletName, setOutletName] = useState(() => getSelectedOutlet()?.name ?? '')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')

  const submit = (e: FormEvent) => {
    e.preventDefault()
    onLogin(username, password, outletName)
  }

  return (
    <Panel title={t('login.title')}>
      {expired && !error && <Notice tone="warn">{t('login.expired')}</Notice>}
      {!configured && <Notice tone="warn">{t('login.setup')}</Notice>}
      <form onSubmit={submit}>
        {configured && (
          <label className="ui-field">
            {t('login.outlet')}
            <select value={outletName} onChange={(e) => setOutletName(e.target.value)} required>
              <option value="" disabled>
                {t('login.chooseOutlet')}
              </option>
              {outlets.map((o) => (
                <option key={o.name} value={o.name}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="ui-field">
          {t('login.username')}
          <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
        </label>
        <label className="ui-field">
          {t('login.password')}
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
          />
        </label>
        <div className="actions">
          <Button type="submit" disabled={!configured || !outletName || loading || !username || !password}>
            {loading ? t('login.signingIn') : t('login.signIn')}
          </Button>
        </div>
      </form>
      {error && <Notice tone="error">{error}</Notice>}
    </Panel>
  )
}

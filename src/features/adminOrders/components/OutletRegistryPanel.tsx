import { useCallback, useEffect, useState } from 'react'
import { getSelectedOutlet, refreshOutlets, registryOutlet, type AuthContext } from '@/services/api'
import { Button, DataTable, Field, FormRow, Notice, Panel, TextInput } from '@/components/ui'
import { useI18n } from '@/i18n'
import { checkOutletDeployment, fetchRegisteredOutlets, registerOutlet, type RegisteredOutlet } from '../api'

type Msg = { tone: 'info' | 'error' | 'warn'; text: string }

/** Accepts a bare deployment ID or a pasted /exec URL. */
const deploymentIdFrom = (v: string) => v.trim().match(/AKfy[\w-]+/)?.[0] ?? v.trim()

/**
 * Admin ▸ New outlet ▸ Register: after an outlet's script is deployed, save its
 * script + deployment IDs in the registry so it appears on the login screen and
 * in `npm run deploy /all` without editing config files.
 */
export function OutletRegistryPanel({ auth }: { auth: AuthContext }) {
  const { t } = useI18n()
  const [list, setList] = useState<RegisteredOutlet[]>([])
  const [name, setName] = useState('')
  const [scriptId, setScriptId] = useState('')
  const [deployment, setDeployment] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<Msg | null>(null)

  const onRegistry = !!registryOutlet && getSelectedOutlet()?.name === registryOutlet.name

  const load = useCallback(async () => setList(await fetchRegisteredOutlets()), [])
  useEffect(() => {
    load()
  }, [load])

  const save = async (p: { name: string; scriptId: string; deploymentId: string; active?: boolean }, okText: string) => {
    setBusy(true)
    setMsg(null)
    const r = await registerOutlet(p, auth)
    setBusy(false)
    if (!r.success) return setMsg({ tone: 'error', text: r.error || t('reg.failed') })
    setMsg({ tone: 'info', text: okText })
    load()
    refreshOutlets(true)
    return true
  }

  const register = async () => {
    const deploymentId = deploymentIdFrom(deployment)
    setBusy(true)
    setMsg({ tone: 'info', text: t('reg.checking') })
    const live = await checkOutletDeployment(deploymentId)
    setBusy(false)
    if (!live) return setMsg({ tone: 'error', text: t('reg.notLive') })
    // Its dates would be saved in the wrong zone: the deploy was run without the right timezone=.
    if (live.timeZone && (live.scriptTimeZone !== live.timeZone || live.sheetTimeZone !== live.timeZone)) {
      return setMsg({ tone: 'error', text: t('reg.wrongZone').replaceAll('{zone}', live.timeZone) })
    }
    const code = name.trim().toUpperCase()
    if (await save({ name: code, scriptId: scriptId.trim(), deploymentId }, t('reg.saved').replace('{outlet}', code))) {
      setName('')
      setScriptId('')
      setDeployment('')
    }
  }

  return (
    <Panel title={`🔗 ${t('reg.title')}`}>
      <p className="muted">{t('reg.help')}</p>
      {!onRegistry && <Notice tone="warn">{t('reg.signInRegistry').replace('{outlet}', registryOutlet?.name ?? '?')}</Notice>}
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <FormRow>
        <Field label={t('setup.outletCode')}>
          <TextInput value={name} maxLength={20} placeholder="AA1" onChange={(e) => setName(e.target.value.replace(/[^A-Za-z0-9_-]/g, ''))} />
        </Field>
        <Field label={t('reg.scriptId')}>
          <TextInput value={scriptId} onChange={(e) => setScriptId(e.target.value.trim())} placeholder={t('reg.scriptIdHint')} />
        </Field>
        <Field label={t('reg.deploymentId')}>
          <TextInput value={deployment} onChange={(e) => setDeployment(e.target.value)} placeholder="AKfy… / https://script.google.com/macros/s/…/exec" />
        </Field>
        <div className="actions" style={{ alignSelf: 'end' }}>
          <Button disabled={!onRegistry || busy || name.trim().length < 2 || !scriptId || !deployment.trim()} onClick={register}>
            🔗 {t('reg.register')}
          </Button>
        </div>
      </FormRow>

      <h4>{t('reg.registered')}</h4>
      <DataTable
        rows={list as unknown as Record<string, unknown>[]}
        rowKey={(r) => String(r.name)}
        empty={t('reg.none')}
        columns={[
          { key: 'name', label: t('checkout.outlet') },
          { key: 'scriptId', label: t('reg.scriptId') },
          {
            key: 'url',
            label: 'URL',
            render: (r) => (
              <a href={String(r.url)} target="_blank" rel="noreferrer">
                /exec
              </a>
            ),
          },
          {
            key: 'actions',
            label: '',
            render: (r) => (
              <Button
                variant="ghost"
                disabled={!onRegistry || busy}
                onClick={() =>
                  window.confirm(t('reg.confirmRemove').replace('{outlet}', String(r.name))) &&
                  save(
                    { name: String(r.name), scriptId: String(r.scriptId), deploymentId: String(r.deploymentId), active: false },
                    t('reg.removed').replace('{outlet}', String(r.name)),
                  )
                }
              >
                🗑️
              </Button>
            ),
          },
        ]}
      />
    </Panel>
  )
}

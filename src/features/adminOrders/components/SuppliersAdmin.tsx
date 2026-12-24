import { useCallback, useEffect, useState } from 'react'
import type { AuthContext } from '@/services/api'
import { Badge, Button, DataTable, Field, FormRow, Notice, Panel, TextArea, TextInput } from '@/components/ui'
import { useI18n } from '@/i18n'
import { fetchSuppliers, saveSupplier, type Supplier } from '../api'

type Msg = { tone: 'info' | 'error'; text: string }
const EMPTY: Supplier = { name: '', contactPerson: '', phone: '', email: '', address: '', notes: '', active: true }

/** Admin ▸ Suppliers: add and edit suppliers with contact details. Active ones appear in the product form. */
export function SuppliersAdmin({ auth }: { auth: AuthContext }) {
  const { t } = useI18n()
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [editing, setEditing] = useState<Supplier | null>(null)
  const [isNew, setIsNew] = useState(false)
  const [q, setQ] = useState('')
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(false)
  const [msg, setMsg] = useState<Msg | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    const r = await fetchSuppliers(auth)
    setLoading(false)
    if (!r.ok) setMsg({ tone: 'error', text: r.error ?? '' })
    setSuppliers(r.suppliers)
  }, [auth])
  useEffect(() => {
    load()
  }, [load])

  const ql = q.trim().toLowerCase()
  const rows = suppliers.filter(
    (s) => !ql || [s.name, s.contactPerson, s.phone, s.email].some((v) => (v || '').toLowerCase().includes(ql)),
  )

  const save = async () => {
    if (!editing?.name.trim()) return setMsg({ tone: 'error', text: t('sup.needName') })
    setSaving(true)
    const r = await saveSupplier({ ...editing, name: editing.name.trim() }, isNew, auth)
    setSaving(false)
    if (r.success) {
      setMsg({ tone: 'info', text: `${t('common.saved')} — ${r.data?.name ?? editing.name}` })
      setEditing(null)
      load()
    } else setMsg({ tone: 'error', text: r.error ?? '' })
  }

  const set = <K extends keyof Supplier>(k: K, v: Supplier[K]) => setEditing((e) => (e ? { ...e, [k]: v } : e))

  return (
    <Panel title={`🚚 ${t('sup.title')}`}>
      <p className="muted">{t('sup.help')}</p>
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <FormRow>
        <Field label={t('checkout.search')}>
          <TextInput type="search" value={q} onChange={(e) => setQ(e.target.value)} />
        </Field>
        <div className="actions" style={{ alignSelf: 'end' }}>
          <Button
            onClick={() => {
              setIsNew(true)
              setEditing(EMPTY)
              setMsg(null)
            }}
          >
            ➕ {t('sup.new')}
          </Button>
          <Button variant="ghost" onClick={load} disabled={loading}>
            {loading ? t('common.loading') : '↻'}
          </Button>
        </div>
      </FormRow>

      {editing && (
        <div className="ui-form">
          <FormRow>
            <Field label={t('sup.name')}>
              <TextInput value={editing.name} maxLength={80} disabled={!isNew} onChange={(e) => set('name', e.target.value)} />
            </Field>
            <Field label={t('sup.contactPerson')}>
              <TextInput value={editing.contactPerson} maxLength={80} onChange={(e) => set('contactPerson', e.target.value)} />
            </Field>
            <Field label={t('sup.phone')}>
              <TextInput type="tel" value={editing.phone} maxLength={40} onChange={(e) => set('phone', e.target.value)} />
            </Field>
            <Field label="Email">
              <TextInput type="email" value={editing.email} maxLength={120} onChange={(e) => set('email', e.target.value)} />
            </Field>
          </FormRow>
          <FormRow>
            <Field label={t('sup.address')}>
              <TextArea rows={2} value={editing.address} maxLength={300} onChange={(e) => set('address', e.target.value)} />
            </Field>
            <Field label={t('sup.notes')}>
              <TextArea rows={2} value={editing.notes} maxLength={300} onChange={(e) => set('notes', e.target.value)} />
            </Field>
            <label className="ui-field" style={{ flexDirection: 'row', alignItems: 'center', gap: '0.5rem', alignSelf: 'end' }}>
              <input type="checkbox" checked={editing.active} onChange={(e) => set('active', e.target.checked)} /> {t('adm.active')}
            </label>
          </FormRow>
          {!isNew && <p className="muted">{t('sup.noRename')}</p>}
          <div className="actions">
            <Button onClick={save} disabled={saving}>
              💾 {t('common.save')}
            </Button>
            <Button variant="ghost" onClick={() => setEditing(null)}>
              {t('common.cancel')}
            </Button>
          </div>
        </div>
      )}

      <DataTable
        rows={rows as unknown as Record<string, unknown>[]}
        rowKey={(r) => String(r.name)}
        empty={loading ? t('common.loading') : t('sup.none')}
        columns={[
          { key: 'name', label: t('sup.name') },
          { key: 'contactPerson', label: t('sup.contactPerson') },
          {
            key: 'phone',
            label: t('sup.phone'),
            render: (r) => (r.phone ? <a href={`tel:${String(r.phone).replace(/[^\d+]/g, '')}`}>{String(r.phone)}</a> : '—'),
          },
          { key: 'email', label: 'Email', render: (r) => (r.email ? <a href={`mailto:${String(r.email)}`}>{String(r.email)}</a> : '—') },
          { key: 'address', label: t('sup.address') },
          { key: 'active', label: t('adm.active'), render: (r) => <Badge tone={r.active ? 'ok' : 'bad'}>{r.active ? 'Y' : 'N'}</Badge> },
          {
            key: 'act',
            label: '',
            render: (r) => (
              <Button
                variant="ghost"
                onClick={() => {
                  setIsNew(false)
                  setEditing({ ...EMPTY, ...(r as unknown as Supplier) })
                  setMsg(null)
                }}
              >
                ✏️
              </Button>
            ),
          },
        ]}
      />
    </Panel>
  )
}

import { useState } from 'react'
import type { AuthContext } from '@/services/api'
import { SubTabs } from '@/components/ui'
import { useI18n } from '@/i18n'
import { AdminOrdersPanel } from './AdminOrdersPanel'
import { ProductsAdmin } from './ProductsAdmin'
import { SuppliersAdmin } from './SuppliersAdmin'
import { ChecklistDefsAdmin, ChecklistQuestionsAdmin } from './ChecklistAdmin'
import { BomAdmin, AutomationAdmin } from './SmartPicksBomAdmin'
import { PeopleAdmin } from './PeopleAdmin'
import { PrintersAdmin } from './PrintersAdmin'
import { KitchenReportAdmin } from './KitchenReportAdmin'
import { OutletSetupWizard } from './OutletSetupWizard'
import { OutletRegistryPanel } from './OutletRegistryPanel'

type Tab = 'orders' | 'products' | 'suppliers' | 'checklistdefs' | 'checklistquestions' | 'smartpicks' | 'bom' | 'people' | 'printer' | 'kitchen' | 'setup'

/** Admin panel — mirrors ui_adminOrders.html's 8 sub-tabs. */
export function AdminPanel({ auth }: { auth: AuthContext }) {
  const { t } = useI18n()
  const [tab, setTab] = useState<Tab>('orders')
  const [checklistId, setChecklistId] = useState('')

  return (
    <div className="admin-shell">
      <SubTabs<Tab>
        active={tab}
        onChange={setTab}
        tabs={[
          { id: 'orders', label: `📋 ${t('adm.orders')}` },
          { id: 'products', label: `📦 ${t('adm.products')}` },
          { id: 'suppliers', label: `🚚 ${t('sup.tab')}` },
          { id: 'checklistdefs', label: `📁 ${t('adm.checklists')}` },
          { id: 'checklistquestions', label: `❓ ${t('adm.questions')}` },
          { id: 'smartpicks', label: `⚙️ ${t('adm.automation')}` },
          { id: 'bom', label: `🧾 ${t('adm.bom')}` },
          { id: 'people', label: `👥 ${t('adm.people')}` },
          { id: 'printer', label: `🖨️ ${t('adm.printers')}` },
          { id: 'kitchen', label: `🍳 ${t('adm.kitchen') || 'Kitchen Report'}` },
          { id: 'setup', label: `🏪 ${t('setup.tab')}` },
        ]}
      />
      {tab === 'orders' && <AdminOrdersPanel auth={auth} />}
      {tab === 'products' && <ProductsAdmin auth={auth} />}
      {tab === 'suppliers' && <SuppliersAdmin auth={auth} />}
      {tab === 'checklistdefs' && (
        <ChecklistDefsAdmin
          auth={auth}
          onManageQuestions={(id) => {
            setChecklistId(id)
            setTab('checklistquestions')
          }}
        />
      )}
      {tab === 'checklistquestions' && <ChecklistQuestionsAdmin auth={auth} checklistId={checklistId} onChecklistChange={setChecklistId} />}
      {tab === 'smartpicks' && <AutomationAdmin auth={auth} />}
      {tab === 'bom' && <BomAdmin auth={auth} />}
      {tab === 'people' && <PeopleAdmin auth={auth} />}
      {tab === 'printer' && <PrintersAdmin auth={auth} />}
      {tab === 'kitchen' && <KitchenReportAdmin auth={auth} />}
      {tab === 'setup' && (
        <>
          <OutletSetupWizard auth={auth} />
          <OutletRegistryPanel auth={auth} />
        </>
      )}
    </div>
  )
}

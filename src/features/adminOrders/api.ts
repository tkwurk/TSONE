import { api, callApi, callPositional, callSecure, registryOutlet } from '@/services/api'
import type { AuthContext } from '@/services/api'

// ---------- Products ----------
export type AdminProduct = Record<string, unknown>
export interface ProductsBundle {
  products: AdminProduct[]
  categories: string[]
  navCategories: string[]
  suppliers: string[]
}
export const fetchAdminProducts = async (auth: AuthContext): Promise<ProductsBundle> => {
  const r = await callSecure<Partial<ProductsBundle>>('getProductsForAdminSecure', {}, auth)
  const d = r.data ?? {}
  return {
    products: Array.isArray(d.products) ? d.products : [],
    categories: d.categories ?? [],
    navCategories: d.navCategories ?? [],
    suppliers: d.suppliers ?? [],
  }
}
export const saveProduct = (product: Record<string, string>, auth: AuthContext) =>
  callSecure<{ productCode?: string }>('saveProductSecure', { product }, auth)
export const updateProductFields = (
  p: { productCode: string; type: string; name?: string; price?: number | string; currency?: string; active?: 'Y' | 'N' },
  auth: AuthContext,
  // The server matches on productType: a Sell and a Buy product can share a code.
) => callSecure('updateProductFieldsSecure', { ...p, productType: p.type }, auth)

// ---------- Extra currencies ----------
export interface ExtraCurrencies {
  /** False on outlets whose server does not support them (yet): hide everything about them. */
  ready: boolean
  codes: string[]
}
export const NO_EXTRA_CURRENCIES: ExtraCurrencies = { ready: false, codes: [] }
export const fetchExtraCurrencies = async (auth: AuthContext): Promise<ExtraCurrencies> => {
  const r = await api.outletSettings<{ extraCurrencies?: string[]; extraCurrenciesReady?: boolean }>(auth)
  return r.success && r.data?.extraCurrenciesReady ? { ready: true, codes: r.data.extraCurrencies ?? [] } : NO_EXTRA_CURRENCIES
}
export const saveExtraCurrencies = (currencies: string[], auth: AuthContext) =>
  api.saveExtraCurrencies<{ extraCurrencies: string[] }>(currencies, auth)

// ---------- Checklist admin ----------
export interface ChecklistDefAdmin {
  id: string
  name: string
  description?: string
  status?: string
  assignedRoles?: string
  reviewerRoles?: string
  outlets?: string
  sortOrder?: number | string
}
export interface ChecklistQuestionAdmin {
  sn: string
  checklistId: string
  question: string
  questionType: string
  dropdownValues?: string
  status?: string
  outlet?: string
  category?: string
  mandatory?: boolean | string
  order?: number | string
}
const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : [])
export const fetchAllDefs = async (auth: AuthContext) =>
  arr<ChecklistDefAdmin>((await callPositional('getAllChecklistDefinitions', [auth.deviceId, auth.username])).data)
export const fetchRoleOptions = async (auth: AuthContext) =>
  arr<string>((await callPositional('getChecklistRoleOptions', [auth.deviceId, auth.username])).data)
export const saveDef = (payload: Partial<ChecklistDefAdmin>, auth: AuthContext) =>
  callPositional<{ id?: string; action?: string }>('saveChecklistDefinition', [JSON.stringify(payload), auth.deviceId, auth.username])
export const fetchAllQuestions = async (auth: AuthContext, checklistId: string) =>
  arr<ChecklistQuestionAdmin>((await callPositional('getAllChecklistQuestions', [auth.deviceId, auth.username, checklistId])).data)
export const saveQuestion = (payload: Partial<ChecklistQuestionAdmin>, auth: AuthContext) =>
  callPositional<{ sn?: string; action?: string }>('saveChecklistQuestion', [JSON.stringify(payload), auth.deviceId, auth.username])

// ---------- Smart picks ----------
export interface SmartPicksInfo {
  triggerActive?: boolean
  lastUpdated?: string
  totalRows?: number
  hour?: number
}
export const fetchSmartPicksInfo = (auth: AuthContext) => callSecure<SmartPicksInfo>('getSmartPicksTriggerInfoSecure', {}, auth)
export const scheduleSmartPicks = (hour: number, auth: AuthContext) =>
  callSecure<{ message?: string }>('scheduleSmartPicksTriggerSecure', { hour }, auth)
export const removeSmartPicks = (auth: AuthContext) => callSecure<{ removed?: number }>('removeSmartPicksTriggerSecure', {}, auth)
export const refreshSmartPicksNow = (auth: AuthContext) =>
  callSecure<{ message?: string; totalRows?: number; updatedAt?: string }>('refreshSmartPicksSecure', {}, auth)

// ---------- Stock history batch ----------
export interface StockHistoryJobInfo {
  triggerActive: boolean
  scheduleHour?: number | null
  timeZone?: string
  lastRun?: string | null
  lastBusinessDate?: string | null
  sheetName?: string
}
export const fetchStockHistoryJobInfo = (auth: AuthContext) =>
  api.stockHistoryStatus<StockHistoryJobInfo>(auth)
export const scheduleStockHistoryJob = (hour: number, auth: AuthContext) =>
  api.scheduleStockHistory<{ message?: string }>(hour, auth)
export const runStockHistoryJobNow = (auth: AuthContext) =>
  api.runStockHistory<{ message?: string; date?: string; totalRows?: number }>(auth)

// ---------- Cooking stock alerts (auto cook requests + push notifications) ----------
export interface CookAlertStatus {
  installed?: boolean
  sweepMinutes?: number
  reminderMinutes?: number
  /** FIREBASE_SERVICE_ACCOUNT is set on this outlet. */
  pushConfigured?: boolean
  /** Devices of this outlet registered for push. */
  pushDevices?: number
}
export interface SweepOutletResult {
  outlet: string
  products: number
  below: number
  created: number
  updated: number
  /** Pushes delivered by this check. */
  push: number
  /** Why nothing was pushed (not-configured, no-devices) or the error. */
  pushNote: string
}
export interface SweepResult {
  summary?: { outlets?: SweepOutletResult[]; errors?: { outlet: string; error: string }[] }
}
export const fetchCookAlertStatus = (auth: AuthContext) => callSecure<CookAlertStatus>('getCookingAlertStatusSecure', {}, auth)
export const installCookAlerts = (auth: AuthContext) => callSecure('installCookingAlertTriggerSecure', {}, auth)
export const removeCookAlerts = (auth: AuthContext) => callSecure('removeCookingAlertTriggerSecure', {}, auth)
export const runCookAlertSweep = (auth: AuthContext) => callSecure<SweepResult>('runCookingAlertSweepNowSecure', {}, auth)

// ---------- BOM ----------
export interface BomLine {
  bomId: string
  unitProductCode: string
  recipeItemCode: string
  itemQuantity?: number | string
  itemQuantityDisplay?: string
  status?: string
}
export interface BomSummary {
  sheetName?: string
  totalLines?: number
  unitProductCount?: number
  lines: BomLine[]
}
export const fetchBom = async (auth: AuthContext) => {
  const r = await callSecure<BomSummary>('getBomForAdminSecure', {}, auth)
  return { ok: r.ok, error: r.error, data: r.data ? { ...r.data, lines: arr<BomLine>(r.data.lines) } : null }
}

// ---------- People ----------
export interface Person {
  person_id: string
  display_name: string
  role: string
  outlet: string
  email?: string
  pin_code?: string
  active?: string | boolean
  can_login?: string | boolean
  extra_tabs?: string
  denied_tabs?: string
  department?: string
  position?: string
}
export const fetchPeople = async (auth: AuthContext) => {
  const r = await callSecure<{ people?: Person[] }>('getPeopleForAdminSecure', {}, auth)
  return { ok: r.ok, error: r.error, people: arr<Person>(r.data?.people) }
}
export const savePerson = (person: Partial<Person>, auth: AuthContext) => callSecure('savePersonSecure', { person }, auth)
export const clearUsersCache = (auth: AuthContext) => callSecure('clearAllUsersCacheSecure', {}, auth)

// ---------- Printers ----------
export interface PrinterCfg {
  outlet: string
  printerName?: string
  printerType?: string
  updatedBy?: string
  updatedAt?: string
  autoPrint?: boolean
  drawerPin?: string
}
export const fetchOutlets = async (auth: AuthContext): Promise<string[]> => {
  const r = await callSecure<{ outlets?: string[] } | Array<string | { name: string }>>(
    'getOutletsForAdminSecure',
    { deviceId: auth.deviceId, username: auth.username },
    auth,
  )
  const d = r.data
  const list = Array.isArray(d) ? d.map((o) => (typeof o === 'string' ? o : o.name)) : (d?.outlets ?? [])
  return list.filter(Boolean)
}
export const fetchAllPrinters = async (auth: AuthContext) => {
  const r = await callSecure<{ printers?: PrinterCfg[] } | PrinterCfg[]>('getAllPrintersSecure', {}, auth)
  const d = r.data
  return Array.isArray(d) ? d : arr<PrinterCfg>(d?.printers)
}
export const fetchOutletPrinter = async (outlet: string, auth: AuthContext) =>
  (await callSecure<{ printer?: PrinterCfg | null }>('getOutletPrinterSecure', { outlet }, auth)).data?.printer ?? null
export const savePrinter = (p: { outlet: string; printerName: string; printerType: string }, auth: AuthContext) =>
  callSecure<{ message?: string }>('saveOutletPrinterSecure', p, auth)
export const deletePrinter = (outlet: string, auth: AuthContext) => callSecure('deleteOutletPrinterSecure', { outlet }, auth)
export const saveAutoPrint = (outlet: string, autoPrint: boolean, auth: AuthContext) =>
  callSecure('saveOutletAutoPrintSecure', { outlet, autoPrint }, auth)
export const saveDrawerPinMode = (outlet: string, drawerPin: string, auth: AuthContext) =>
  callSecure('saveOutletDrawerPinSecure', { outlet, drawerPin }, auth)
export const saveUnlockPin = (outlet: string, pin: string, auth: AuthContext) =>
  callSecure('saveDrawerUnlockPinSecure', { outlet, pin }, auth)
export const activateUnlockPin = (outlet: string, auth: AuthContext) => callSecure('activateDrawerUnlockPinSecure', { outlet }, auth)
export const fetchUnlockStatus = (outlet: string, auth: AuthContext) =>
  callSecure<{ pinConfigured?: boolean; pinWindowActive?: boolean; activeUntil?: string | null }>('getDrawerUnlockAdminSecure', { outlet }, auth)

export const yn = (v: unknown) => {
  const s = String(v ?? '').trim().toUpperCase()
  return v === true || s === 'Y' || s === 'YES' || s === 'TRUE' || s === '1'
}

// ---------- New outlet setup (wizard) ----------
export type PaymentModule = 'selling' | 'deposit' | 'purchasing' | 'localpurchasing' | 'investment'
export type AccountType = 'Expense' | 'Deposit' | 'Investment'
export interface OutletSetupMethod {
  name: string
  modules: PaymentModule[]
  openDrawer: boolean
  autoDeposit: boolean
}
export interface OutletSetupAnswers {
  outlet: string
  title: string
  /** Main currency; fixed once the outlet is created. */
  currency: string
  /** IANA zone, e.g. "Asia/Karachi"; fixed too. */
  timeZone: string
  admin: { personId: string; displayName: string; pin: string; email: string }
  paymentMethods: OutletSetupMethod[]
  accounts: { name: string; type: AccountType }[]
  attendance: boolean
}
export interface OutletSetupResult {
  outlet: string
  spreadsheetId: string
  spreadsheetUrl: string
  tabs: string[]
  adminUsername: string
  currency?: string
  timeZone?: string
}
/** Reuse the same `requestId` when retrying, so the spreadsheet is created once. */
export const createOutletSpreadsheet = (answers: OutletSetupAnswers, requestId: string, auth: AuthContext) =>
  api.outletSetup<OutletSetupResult>({ ...answers, clientRequestId: requestId }, auth)

// ---------- Outlet registry ----------
export interface RegisteredOutlet {
  name: string
  url: string
  scriptId: string
  deploymentId: string
}
/** Outlets registered on the registry outlet (public list, includes script IDs). */
export async function fetchRegisteredOutlets(): Promise<RegisteredOutlet[]> {
  if (!registryOutlet) return []
  const r = await callApi<{ steps?: Record<string, { success?: boolean; data?: { outlets?: RegisteredOutlet[] } }> }>(
    'outlet.registry.requested',
    {},
    undefined,
    { url: registryOutlet.url },
  )
  const step = r.success ? r.data?.steps?.outletRegistry : undefined
  return step?.success && Array.isArray(step.data?.outlets) ? step.data.outlets : []
}
export interface DeploymentHealth {
  /** Zone defined in the outlet's OutletSettings ('' = none). */
  timeZone?: string
  scriptTimeZone?: string
  sheetTimeZone?: string
}
/** The deployment's health answer, or null when it does not respond (code not pushed / Web App not live). */
export async function checkOutletDeployment(deploymentId: string): Promise<DeploymentHealth | null> {
  const r = await callApi<DeploymentHealth>('health', {}, undefined, { url: `https://script.google.com/macros/s/${deploymentId.trim()}/exec` })
  return r.success === true ? (r.data ?? {}) : null
}
/** Must be sent while signed in to the registry outlet: the registry lives in its sheet. */
export const registerOutlet = (p: { name: string; scriptId: string; deploymentId: string; active?: boolean }, auth: AuthContext) =>
  api.registerOutlet<RegisteredOutlet & { active: boolean; updated: boolean }>(p, auth)

// ---------- Suppliers ----------
export interface Supplier {
  name: string
  contactPerson: string
  phone: string
  email: string
  address: string
  notes: string
  active: boolean
  updatedBy?: string
  updatedAt?: string
}
export const fetchSuppliers = async (auth: AuthContext): Promise<{ ok: boolean; error: string | null; suppliers: Supplier[] }> => {
  const r = await api.suppliers<{ suppliers?: Supplier[] }>(auth)
  return { ok: r.success, error: r.error ?? null, suppliers: r.data?.suppliers ?? [] }
}
/** `isNew` adds a supplier (name must be unused); otherwise updates the one with that name. */
export const saveSupplier = (supplier: Supplier, isNew: boolean, auth: AuthContext) =>
  api.saveSupplier<{ name: string; created: boolean }>({ supplier, isNew }, auth)

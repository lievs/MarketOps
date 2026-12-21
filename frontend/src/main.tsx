import { createContext, FormEvent, ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Activity, ArrowDownRight, ArrowRight, ArrowUpRight, AudioLines, Bell, Boxes, CalendarDays,
  ChartNoAxesCombined, ChevronDown, CircleHelp, CirclePlus, ClipboardList, CloudUpload,
  Crosshair, Database, LayoutDashboard, LogOut, Menu, PackageSearch, ReceiptText, RefreshCw, Settings2,
  ShoppingBag, SlidersHorizontal, Wallet, X,
} from 'lucide-react'
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { api, ApiError } from './api'
import './styles.css'

type Cabinet = {
  id: string; name: string; marketplace: 'wildberries' | 'ozon'; demo: boolean; timezone: string
  status: string; last_sync_at: string | null; sync_error: string | null; streams: string[]
  access_role?: 'owner' | 'viewer'
  stream_statuses?: Record<string, { count?: number; error?: string | null; synced_at?: string }>
}
type User = { id: string; name: string }
type Metric = { value: string | null; previous_value: string | null; change_pct: string | null; change_pp: string | null }
type Metrics = Record<string, Metric>
type Pulse = { status: string; date: string; totals: Metrics; source_issues?: Record<string, string>; categories: { category_id: string; metrics: Metrics }[] }
const CabinetReadOnly = createContext(false)
type Point = { date: string; metrics: Record<string, string | null>; status: string }
type Campaign = { id: string; name: string; sku: string | null; status: string; bid: string | null; bid_min?: string | null; bid_max?: string | null; bid_unit?: string | null; mode: string; dry_run: boolean; version: number }
type Rule = {
  id: string; name: string; kind: string; scope: string; enabled: boolean; version: number
  category_id: string | null; campaign_id: string | null
  conditions: { metric: string; window: string; op: string; value: string }[]
}
type Item = {
  sku: string; name: string; category: string; stock: number | null; price: string | null; capital: string | null
  unit_cost: string | null; is_excess: boolean; effective_stock: string | null; excess_days_threshold: string
  stock_wb?: number; in_way_to_client?: number; in_way_from_client?: number; buyout_pct_14?: number | null
  coverage_days: string | null; retail_value: string | null; status: string; policy: Record<string, string | number | null>
}
type Event = {
  id: string; entity_id: string; action: string; source: string; outcome: string
  occurred_at: string; snapshot_before: Record<string, unknown>; snapshot_after: Record<string, unknown>; sku: string | null
}
type CompetitorPrice = { price: string; observed_at: string; source?: string }
type Competitor = {
  id: string; sku: string | null; external_sku: string; marketplace: string; url: string
  brand?: string | null; name?: string | null
  prices: Record<string, CompetitorPrice>
  browser_prices?: Record<string, CompetitorPrice>
  price_check?: { at: string; error: string | null }
}
type Notice = { id: string; text: string; status: string; created_at: string }
type AbcRow = { sku: string; name: string; category: string; group: string | null; value: string | null; share_pct: string | null }
type Impact = { status: string; before: { from: string; to: string }; after: { from: string; to: string }; metrics: Metrics }
type List<T> = { items: T[] }
type AdvertisingReport = List<Point> & {
  first_data_date: string | null
  last_data_date: string | null
  campaign_count: number
  campaigns_with_data: number
  totals: Record<string, string | null>
  campaigns: Record<string, Record<string, string | null>>
}
type Page = 'overview' | 'pulse' | 'campaigns' | 'inventory' | 'competitors' | 'abc' | 'pnl' | 'finance' | 'supply' | 'lost-goods' | 'audit' | 'notifications' | 'settings'
type Modal = 'cabinet' | 'rule' | null
type FetchState<T> = { value: T | null; error: string; loading: boolean }

const navigation = [
  { label: 'Аналитика', links: [
    { id: 'overview', label: 'Обзор', icon: LayoutDashboard },
    { id: 'pulse', label: 'Рука на пульсе', icon: Activity },
    { id: 'abc', label: 'ABC-анализ', icon: AudioLines },
    { id: 'pnl', label: 'Отчёт P&L', icon: Wallet },
    { id: 'finance', label: 'Финансовые операции', icon: ReceiptText },
  ] },
  { label: 'Управление', links: [
    { id: 'campaigns', label: 'Реклама', icon: Crosshair },
    { id: 'inventory', label: 'Остатки', icon: Boxes },
    { id: 'supply', label: 'Свод поставок', icon: ClipboardList },
    { id: 'lost-goods', label: 'Потеряшки', icon: PackageSearch },
    { id: 'competitors', label: 'Конкуренты', icon: PackageSearch },
    { id: 'audit', label: 'Журнал действий', icon: ClipboardList },
  ] },
  { label: 'Кабинет', links: [
    { id: 'notifications', label: 'Уведомления', icon: Bell },
    { id: 'settings', label: 'Настройки', icon: Settings2 },
  ] },
] as const

const title: Record<Page, string> = {
  overview: 'Обзор кабинета', pulse: 'Рука на пульсе', campaigns: 'Реклама', inventory: 'Остатки',
  competitors: 'Конкуренты', abc: 'ABC-анализ', pnl: 'Отчёт P&L', finance: 'Финансовые операции', supply: 'Свод поставок', audit: 'Журнал действий',
  'lost-goods': 'Потеряшки', notifications: 'Уведомления', settings: 'Настройки кабинета',
}

const metricNames: Record<string, string> = {
  sales_revenue: 'Продажи', sales_units: 'Продажи, шт.', orders_units: 'Заказы, шт.',
  orders_revenue: 'Заказы, ₽', carts: 'Корзины', ad_spend: 'Расход на рекламу',
  drr_orders_pct: 'ДРР в заказы', drr_sales_pct: 'ДРР в продажи', margin_rub: 'Маржа',
  margin_pct: 'Маржинальность', ctr_pct: 'CTR', cpc: 'CPC', cpm: 'CPM', spend: 'Расход',
  impressions: 'Показы', clicks: 'Клики', cart_conversion_pct: 'Конверсия в корзину',
  cart_conversion_delta_pp: 'Изменение конверсии', net_revenue: 'Чистая выручка', returns: 'Возвраты',
  cogs: 'Себестоимость', commissions: 'Комиссии', logistics: 'Логистика', storage: 'Хранение',
  acceptance: 'Приёмка', penalties: 'Штрафы',
  deductions: 'Прочие удержания', adjustments: 'Доплаты', payout: 'К перечислению за товары',
  settlement: 'Расчёт с WB после удержаний', acquiring: 'Эквайринг',
}
const statusNames: Record<string, string> = {
  ready: 'Подключён', error: 'Ошибка', active: 'Активна', paused: 'На паузе', unknown: 'Нет данных',
  archived: 'В архиве', pending: 'Ожидает данных', partial: 'Частичные данные', complete: 'Есть данные',
  critical: 'Критический', low: 'Мало', overstock: 'Избыток', no_sales: 'Нет продаж', ok: 'В норме',
  user: 'Пользователь', automation: 'Автоматизация', marketplace_sync: 'Синхронизация',
  applied: 'Применено', observed: 'Обнаружено', simulated: 'Dry Run', failed: 'Ошибка',
  sent: 'Доставлено', queued: 'В очереди', unconfigured: 'Telegram не настроен', skipped: 'Отключено настройками',
  bid_changed: 'Изменение ставки', price_changed: 'Изменение цены', stock_changed: 'Изменение остатка',
  content_hash_changed: 'Изменение контента', main_image_url_changed: 'Изменение фото',
  status_changed: 'Статус кампании', bid_settings_changed: 'Режим ставок',
  ad_rule_changed: 'Изменение правила', credentials_updated: 'Обновление реквизитов',
}
const campaignStatuses: Record<string, string> = {
  active: 'Активна', paused: 'На паузе', completed: 'Завершена', ready: 'Готова к запуску',
  declined: 'Отклонена', deleting: 'Удаляется', archived: 'В архиве', unknown: 'Прочие',
}

const intFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 })
const decimalFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 })
const compactFormat = new Intl.NumberFormat('ru-RU', { notation: 'compact', maximumFractionDigits: 1 })
const dateFormat = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' })
const timeFormat = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Moscow' })
const skipMarketNames = { wildberries: 'Wildberries', ozon: 'Ozon' }
const initialPage = (): Page => navigation.flatMap(group => [...group.links]).some(link => link.id === location.hash.slice(1))
  ? location.hash.slice(1) as Page : 'overview'
const asDate = (day: string) => dateFormat.format(new Date(day + 'T12:00:00'))
const money = (value?: string | null) => value == null ? '—' : `${intFormat.format(Number(value))} ₽`
const number = (value?: string | number | null) => value == null ? '—' : decimalFormat.format(Number(value))
const metricValue = (key: string, value?: string | null) => {
  if (value == null) return '—'
  if (key.endsWith('_pct')) return `${number(value)}%`
  if (key.endsWith('_units') || ['carts', 'clicks', 'impressions'].includes(key)) return number(value)
  return money(value)
}

function useQuery<T>(path: string | null, revision: number): FetchState<T> {
  const [state, setState] = useState<FetchState<T> & { path: string | null }>({
    path, value: null, error: '', loading: Boolean(path),
  })
  useEffect(() => {
    let cancelled = false
    setState(previous => ({ path, value: previous.path === path ? previous.value : null, error: '', loading: Boolean(path) }))
    if (path) api<T>(path).then(
      value => { if (!cancelled) setState({ path, value, loading: false, error: '' }) },
      error => { if (!cancelled) setState({ path, value: null, loading: false, error: error.message }) },
    )
    return () => { cancelled = true }
  }, [path, revision])
  return state.path === path ? state : { value: null, error: '', loading: Boolean(path) }
}

function Logo() {
  return <div className="logo"><span className="logo-icon"><AudioLines size={23} strokeWidth={2.4} /></span><span>Market<span>Ops</span></span></div>
}

function Badge({ status }: { status: string }) {
  const tone = ['ready', 'active', 'ok', 'sent', 'applied', 'complete'].includes(status) ? 'green'
    : ['error', 'critical', 'failed'].includes(status) ? 'red' : ['low', 'overstock', 'queued', 'partial'].includes(status) ? 'amber' : 'neutral'
  return <span className={`badge ${tone}`}>{statusNames[status] ?? status}</span>
}

function Delta({ metric, invert = false }: { metric?: Metric; invert?: boolean }) {
  const difference = metric?.change_pp ?? metric?.change_pct
  if (difference == null) return <span className="muted">—</span>
  const numeric = Number(difference)
  const direction = numeric * (invert ? -1 : 1)
  const Icon = numeric < 0 ? ArrowDownRight : ArrowUpRight
  return <span className={`delta ${direction < 0 ? 'down' : direction > 0 ? 'up' : 'flat'}`}>
    {numeric !== 0 && <Icon size={13} />}{numeric > 0 ? '+' : ''}{number(numeric)}{metric?.change_pp != null ? ' п.п.' : '%'}
  </span>
}

function Empty({ children }: { children: ReactNode }) {
  return <div className="empty"><Database size={23} /><div>{children}</div></div>
}

function Data<T>({ query, children }: { query: FetchState<T>; children: (value: T) => ReactNode }) {
  if (query.error) return <div className="error" role="alert">{query.error}</div>
  if (query.loading && query.value === null) return <div className="loading" role="status">Загрузка…</div>
  return query.value === null ? null : children(query.value)
}

function Table({ headers, children, dense = false }: { headers: string[]; children: ReactNode; dense?: boolean }) {
  return <div className="table-wrap"><table className={dense ? 'dense-table' : undefined}><thead><tr>{headers.map(name => <th key={name}>{name}</th>)}</tr></thead><tbody>{children}</tbody></table></div>
}

function DatePicker({ days, setDays }: { days: number; setDays: (days: number) => void }) {
  return <label className="select-button"><CalendarDays size={16} />
    <select aria-label="Период" value={days} onChange={event => setDays(Number(event.target.value))}>
      <option value={7}>Последние 7 дней</option><option value={14}>Последние 14 дней</option><option value={30}>Последние 30 дней</option>
    </select><ChevronDown size={14} />
  </label>
}

function Panel({ title: heading, detail, action, children }: { title: string; detail?: string; action?: ReactNode; children: ReactNode }) {
  return <section className="panel"><div className="panel-head"><div><h2>{heading}</h2>{detail && <p>{detail}</p>}</div>{action}</div>{children}</section>
}

function Chart({ points, selection }: { points: Point[]; selection: string }) {
  const values = points.map(item => ({ date: asDate(item.date), value: item.metrics[selection] == null ? null : Number(item.metrics[selection]) }))
  if (!values.some(item => item.value !== null)) return <Empty>За этот период метрик пока нет</Empty>
  return <div className="chart" aria-label={`График «${metricNames[selection]}»`}>
    <ResponsiveContainer width="100%" height={255}>
      <AreaChart data={values} margin={{ top: 10, right: 20, left: 4, bottom: 0 }}>
        <defs><linearGradient id="chart-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#7650e8" stopOpacity={0.23} /><stop offset="100%" stopColor="#7650e8" stopOpacity={0.018} /></linearGradient></defs>
        <CartesianGrid vertical={false} stroke="#e9e9f2" strokeDasharray="4 5" />
        <XAxis dataKey="date" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: '#74778c' }} tickMargin={10} minTickGap={24} />
        <YAxis width={62} tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: '#74778c' }} tickFormatter={value => `${compactFormat.format(value)}${selection.endsWith('_pct') ? '%' : ''}`} />
        <Tooltip formatter={value => [metricValue(selection, String(value)), metricNames[selection]]} contentStyle={{ border: '1px solid #e5e2f0', borderRadius: 12 }} />
        <Area type="monotone" dataKey="value" stroke="#7047e5" strokeWidth={2.7} fill="url(#chart-fill)" activeDot={{ r: 5 }} isAnimationActive={false} />
      </AreaChart>
    </ResponsiveContainer>
  </div>
}

function AdvertisingOverview({ query, navigate }: { query: FetchState<AdvertisingReport>; navigate: (page: Page) => void }) {
  const [selection, setSelection] = useState('ad_spend')
  const cards = [
    { key: 'ad_spend', icon: Wallet, label: 'Расход на рекламу', tone: 'violet' },
    { key: 'orders_revenue', icon: ShoppingBag, label: 'Заказы из рекламы, ₽', tone: 'blue' },
    { key: 'impressions', icon: Activity, label: 'Показы', tone: 'amber' },
    { key: 'clicks', icon: Crosshair, label: 'Клики', tone: 'green' },
  ]
  return <Data query={query}>{report => <>
    <div className="kpi-grid">{cards.map(({ key, icon: Icon, label, tone }) =>
      <article className="kpi" key={key}>
        <div className="kpi-top"><span className={`kpi-icon ${tone}`}><Icon size={18} /></span>{label}</div>
        <div className="kpi-value">{metricValue(key, report.totals[key])}</div>
      </article>)}</div>
    <Panel title="Статистика рекламы"
      detail={report.first_data_date && report.last_data_date
        ? `Данные за ${asDate(report.first_data_date)} — ${asDate(report.last_data_date)} · Кампаний со статистикой: ${report.campaigns_with_data} из ${report.campaign_count}`
        : `Найдено кампаний: ${report.campaign_count}. Статистики за выбранный период пока нет.`}
      action={<div className="toolbar">
        <select className="field chart-filter" aria-label="Показатель графика" value={selection} onChange={event => setSelection(event.target.value)}>
          {[...cards, { key: 'ctr_pct', label: 'CTR' }, { key: 'drr_orders_pct', label: 'ДРР в заказы' }]
            .map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
        </select>
        <button className="text-button" onClick={() => navigate('campaigns')}>К кампаниям <ArrowRight size={15} /></button>
      </div>}>
      <Chart points={report.items} selection={selection} />
    </Panel>
  </>}</Data>
}

function marginValue(amount: string | null | undefined, percentage: string | null | undefined) {
  return percentage == null ? money(amount) : `${number(percentage)}% · ${money(amount)}`
}

function SummaryCards({ metrics, issues }: { metrics: Metrics; issues?: Record<string, string> }) {
  const cards = [
    { key: 'orders_units', icon: ShoppingBag, label: 'Заказы, шт.' },
    { key: 'orders_revenue', icon: Wallet, label: 'Заказы, ₽' },
    { key: 'sales_revenue', icon: Boxes, label: 'Продажи, шт. / ₽' },
    { key: 'ad_spend', icon: Crosshair, label: 'Расход РК' },
    { key: 'drr_orders_pct', icon: ChartNoAxesCombined, label: 'ДРР в заказы' },
    { key: 'drr_sales_pct', icon: ChartNoAxesCombined, label: 'ДРР в продажи' },
    { key: 'margin_rub', icon: ClipboardList, label: 'Маржа' },
    { key: 'carts', icon: ShoppingBag, label: 'Корзины, факт' },
  ]
  const display = (key: string) => key === 'margin_rub'
    ? marginValue(metrics.margin_rub?.value, metrics.margin_pct?.value)
    : key === 'sales_revenue'
      ? `${number(metrics.sales_units?.value)} / ${money(metrics.sales_revenue?.value)}`
      : metricValue(key, metrics[key]?.value)
  return <div className="kpi-grid summary-grid">{cards.map(({ key, icon: Icon, label }) =>
    <article className="kpi" key={key}>
      <div className="kpi-top">{label}<Icon size={16} aria-hidden="true" /></div>
      <div className="kpi-value">{display(key)}</div>
      <div className="kpi-meta">{issues?.[key] && metrics[key]?.value == null
        ? <span>{issues[key] === 'invalid_credentials'
          ? (key === 'carts' ? 'Токену нужен доступ к аналитике WB' : 'Токену нужен доступ к финансам WB')
          : issues[key] === 'no_rows_for_date'
            ? (key === 'carts' ? 'Нет воронки за этот день' : 'Нет строк финотчёта за этот день')
            : issues[key] === 'pending' ? 'Ожидает загрузки из WB' : streamErrors[issues[key]] ?? 'Проверьте синхронизацию WB'}</span>
        : <><Delta metric={metrics[key]} invert={key.startsWith('drr') || key === 'ad_spend'} /> <span>к предыдущему дню</span></>}</div>
    </article>)}</div>
}

function CategoryTable({ report }: { report: Pulse }) {
  if (!report.categories.length) return <Empty>За этот день данных по категориям пока нет</Empty>
  return <Table dense headers={['Категория', 'Заказы, шт.', 'Продажи, шт. / ₽', 'Расход РК', 'ДРР в заказы', 'ДРР в продажи', 'Маржа']}>
    {report.categories.map(({ category_id, metrics }) => <tr key={category_id}>
      <td><strong>{category_id}</strong></td><td>{number(metrics.orders_units?.value)}</td>
      <td>{number(metrics.sales_units?.value)} / {money(metrics.sales_revenue?.value)}</td><td>{money(metrics.ad_spend?.value)}</td>
      <td>{metricValue('drr_orders_pct', metrics.drr_orders_pct?.value)}</td>
      <td>{metricValue('drr_sales_pct', metrics.drr_sales_pct?.value)}</td>
      <td>{marginValue(metrics.margin_rub?.value, metrics.margin_pct?.value)}</td>
    </tr>)}
  </Table>
}

function Overview({ pulse, series, navigate }: { pulse: FetchState<Pulse>; series: FetchState<List<Point>>; navigate: (page: Page) => void }) {
  const [selection, setSelection] = useState('sales_revenue')
  return <>
    <Data query={pulse}>{report => <SummaryCards metrics={report.totals} issues={report.source_issues} />}</Data>
    <Panel title="Динамика показателей" detail="По дням за выбранный период"
      action={<select className="field chart-filter" aria-label="Показатель графика" value={selection} onChange={event => setSelection(event.target.value)}>
        {['sales_revenue', 'orders_units', 'ad_spend', 'drr_orders_pct', 'drr_sales_pct', 'margin_rub', 'carts'].map(key => <option value={key} key={key}>{metricNames[key]}</option>)}
      </select>}>
      <Data query={series}>{data => <Chart points={data.items} selection={selection} />}</Data>
    </Panel>
    <Panel title="Категории" detail={pulse.value ? `Итоги за ${asDate(pulse.value.date)}` : undefined}
      action={<button className="text-button" onClick={() => navigate('pulse')}>Вся сводка <ArrowRight size={15} /></button>}>
      <Data query={pulse}>{report => <CategoryTable report={report} />}</Data>
    </Panel>
  </>
}

function PulseView({ query }: { query: FetchState<Pulse> }) {
  const [category, setCategory] = useState('')
  return <Data query={query}>{report => {
    const selected = report.categories.find(item => item.category_id === category)
    return <>
      <div className="report-controls">
        <h2>Сводка за {asDate(report.date)}</h2>
        <select className="field" value={selected?.category_id ?? ''} onChange={event => setCategory(event.target.value)} aria-label="Категория">
          <option value="">Все категории</option>
          {report.categories.map(item => <option key={item.category_id}>{item.category_id}</option>)}
        </select>
      </div>
      <SummaryCards metrics={selected?.metrics ?? report.totals} issues={report.source_issues} />
      <Panel title="Категории" detail="Маржа после удержаний маркетплейса, без себестоимости">
        <CategoryTable report={report} />
      </Panel>
    </>
  }}</Data>
}

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const backdropPressed = useRef(false)
  useEffect(() => {
    const listener = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    document.addEventListener('keydown', listener)
    return () => document.removeEventListener('keydown', listener)
  }, [onClose])
  return <div className="overlay"
    onPointerDown={event => { backdropPressed.current = event.target === event.currentTarget }}
    onPointerCancel={() => { backdropPressed.current = false }}
    onClick={event => {
      if (event.target === event.currentTarget && backdropPressed.current) onClose()
      backdropPressed.current = false
    }}><section className="dialog" role="dialog" aria-modal="true" aria-label={title} onClick={event => event.stopPropagation()}>
    <div className="dialog-head"><h2>{title}</h2><button className="icon-button" onClick={onClose} aria-label="Закрыть"><X size={19} /></button></div>
    {children}
  </section></div>
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="form-field"><span>{label}</span>{children}</label>
}

function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true); setError('')
    try { await action() } catch (error) { setError(error instanceof Error ? error.message : 'Ошибка запроса') }
    finally { setBusy(false) }
  }
  return { busy, error, run }
}

function CabinetForm({ onCreated }: { onCreated: (cabinet: Cabinet) => void }) {
  const [market, setMarket] = useState('wildberries')
  const [demo, setDemo] = useState(true)
  const { busy, error, run } = useAction()
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    void run(async () => {
      const credentials = demo ? {} : market === 'wildberries'
        ? { wb_token: form.get('token') } : { client_id: form.get('client_id'), api_key: form.get('token') }
      onCreated(await api<Cabinet>('/cabinets', 'POST', { name: form.get('name'), marketplace: market, demo, credentials }))
    })
  }
  return <form className="form" onSubmit={submit}>
    <Field label="Название"><input className="field" name="name" autoFocus required maxLength={100} placeholder="Название магазина" /></Field>
    <Field label="Маркетплейс"><select className="field" value={market} onChange={event => setMarket(event.target.value)}>
      <option value="wildberries">Wildberries</option><option value="ozon">Ozon</option>
    </select></Field>
    <label className="check"><input type="checkbox" checked={demo} onChange={event => setDemo(event.target.checked)} /> Демо-кабинет</label>
    {!demo && <>
      {market === 'ozon' && <Field label="Client-Id"><input className="field" name="client_id" required autoComplete="off" /></Field>}
      <Field label={market === 'wildberries' ? 'API-токен WB с доступом к продвижению' : 'Seller API Key'}><input className="field" type="password" name="token" required autoComplete="new-password" /></Field>
    </>}
    {error && <div className="error" role="alert">{error}</div>}
    <button className="button primary" disabled={busy}>{busy ? 'Подключение…' : 'Подключить кабинет'}</button>
  </form>
}

function RuleForm({ root, campaigns, onSaved }: { root: string; campaigns: Campaign[]; onSaved: () => void }) {
  const [kind, setKind] = useState('bid')
  const [scope, setScope] = useState('cabinet')
  const { busy, error, run } = useAction()
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    void run(async () => {
      await api(root + '/ad-rules', 'POST', {
        name: data.get('name'), scope, kind, enabled: data.has('enabled'),
        category_id: scope === 'category' ? data.get('category') : null,
        campaign_id: scope === 'campaign' ? data.get('campaign') : null,
        conditions: [{ metric: data.get('metric'), op: data.get('op'), value: data.get('threshold'), window: data.get('window') }],
        action: kind === 'alert' ? { type: 'notify_telegram' } : {
          type: 'change_bid_pct', value: data.get('bid_change'), min_bid: data.get('min'), max_bid: data.get('max'),
          cooldown_minutes: Number(data.get('cooldown')), max_changes_per_day: Number(data.get('limit')),
        },
      })
      onSaved()
    })
  }
  return <form className="form" onSubmit={submit}>
    <Field label="Название правила"><input className="field" name="name" autoFocus required placeholder="Расход выше порога" /></Field>
    <div className="form-row">
      <Field label="Действие"><select className="field" value={kind} onChange={event => setKind(event.target.value)}><option value="bid">Изменить ставку</option><option value="alert">Отправить в Telegram</option></select></Field>
      <Field label="Область"><select className="field" value={scope} onChange={event => setScope(event.target.value)}><option value="cabinet">Все кампании кабинета</option><option value="category">Категория</option><option value="campaign">Кампания</option></select></Field>
    </div>
    {scope === 'cabinet' && kind === 'bid' && <small>Для проверки правила на всех кампаниях включите общий Dry Run в разделе «Реклама».</small>}
    {scope === 'category' && <Field label="Категория"><input className="field" name="category" required /></Field>}
    {scope === 'campaign' && <Field label="Кампания"><select className="field" name="campaign" required>{campaigns.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>}
    <div className="form-row">
      <Field label="Метрика"><select className="field" name="metric">{['drr_orders_pct', 'drr_sales_pct', 'spend', 'ctr_pct', 'cpc', 'cpm', 'impressions', 'clicks', 'cart_conversion_pct', 'cart_conversion_delta_pp'].map(key => <option key={key} value={key}>{metricNames[key]}</option>)}</select></Field>
      <Field label="Окно"><select className="field" name="window"><option value="local_day">Прошедший день</option><option value="1h">Прошедший час</option><option value="24h">Последние 24 часа</option></select></Field>
    </div>
    <div className="form-row">
      <Field label="Условие"><select className="field" name="op"><option value="gt">Больше</option><option value="lt">Меньше</option><option value="eq">Равно</option><option value="gte">Не меньше</option><option value="lte">Не больше</option></select></Field>
      <Field label="Порог"><input className="field" name="threshold" type="number" step="0.01" required defaultValue={10} /></Field>
    </div>
    {kind === 'bid' && <>
      <div className="form-row three">
        <Field label="Шаг, %"><input className="field" name="bid_change" type="number" step="0.01" required defaultValue={-10} /></Field>
        <Field label="Мин. ставка"><input className="field" name="min" type="number" min={0} step="0.01" required defaultValue={100} /></Field>
        <Field label="Макс. ставка"><input className="field" name="max" type="number" min={0} step="0.01" required defaultValue={450} /></Field>
      </div>
      <div className="form-row">
        <Field label="Пауза, мин"><input className="field" name="cooldown" type="number" min={1} max={10080} defaultValue={120} required /></Field>
        <Field label="Изменений в сутки"><input className="field" name="limit" type="number" min={1} max={24} defaultValue={3} required /></Field>
      </div>
    </>}
    <label className="check"><input type="checkbox" name="enabled" /> Включить после создания</label>
    {error && <div className="error" role="alert">{error}</div>}
    <button className="button primary" disabled={busy}>Сохранить правило</button>
  </form>
}

function Advertising({ root, revision, cabinet, refresh, onCreate, statistics }: {
  root: string; revision: number; cabinet: Cabinet; refresh: () => void; onCreate: () => void
  statistics: FetchState<AdvertisingReport>
}) {
  const readOnly = useContext(CabinetReadOnly)
  const campaigns = useQuery<List<Campaign>>(root + '/campaigns?status=active', revision)
  const [bulkFeedback, setBulkFeedback] = useState('')
  const rules = useQuery<List<Rule>>(root + '/ad-rules', revision)
  const { busy, error, run } = useAction()
  const visible = [...(campaigns.value?.items ?? [])]
    .sort((a, b) => Number(Boolean(statistics.value?.campaigns[b.id])) - Number(Boolean(statistics.value?.campaigns[a.id])))
  return <>
    {error && <div className="error" role="alert">{error}</div>}
    {bulkFeedback && <p className="success-banner" role="status">{bulkFeedback}</p>}
    <Panel title="Активные кампании" detail={statistics.value?.first_data_date && statistics.value.last_data_date
      ? `Статистика за ${asDate(statistics.value.first_data_date)} — ${asDate(statistics.value.last_data_date)}`
      : cabinet.demo ? 'Авторежим применяет изменения к демоданным' : 'Для реального кабинета доступен Dry Run'}
      action={!readOnly && <div className="toolbar">
        <button className="button small" disabled={busy || !campaigns.value?.items.length}
          title="Включить проверку по активным, приостановленным и готовым к запуску кампаниям"
          onClick={() => void run(async () => {
            setBulkFeedback('')
            const result = await api<{ updated: number; eligible: number }>(root + '/campaigns/bulk-bid-settings', 'PATCH', { mode: 'auto', dry_run: true })
            setBulkFeedback(`Dry Run включён для ${result.eligible} кампаний. Обновлено: ${result.updated}.`)
            refresh()
          })}>Dry Run для всех</button>
      </div>}>
      {statistics.error && <div className="error" role="alert">{statistics.error}</div>}
      <Data query={campaigns}>{() => visible.length ? <Table dense headers={['Кампания', 'Статус', 'Расход', 'Клики', 'ДРР в заказы', 'Ставка', 'Режим']}>
        {visible.map(item => <tr key={item.id}><td><strong>{item.name}</strong><small className="inline-detail">{item.id} {item.sku && `· ${item.sku}`}</small></td>
          <td><span className={`badge ${item.status === 'active' ? 'green' : 'neutral'}`}>{campaignStatuses[item.status] ?? item.status}</span></td>
          <td>{money(statistics.value?.campaigns[item.id]?.ad_spend)}</td>
          <td>{number(statistics.value?.campaigns[item.id]?.clicks)}</td>
          <td>{metricValue('drr_orders_pct', statistics.value?.campaigns[item.id]?.drr_orders_pct)}</td>
          <td className="nowrap">{item.bid_min && item.bid_max && item.bid_min !== item.bid_max
            ? `${number(item.bid_min)}–${number(item.bid_max)} ₽`
            : item.bid_min != null || item.bid != null ? `${number(item.bid_min ?? item.bid)} ₽` : '—'}
            {item.bid_unit && <small className="inline-detail">{item.bid_unit.toUpperCase()}</small>}</td>
          <td><select className="field compact" aria-label={`Режим ${item.name}`} disabled={busy || readOnly}
            value={item.mode === 'manual' ? 'manual' : item.dry_run ? 'dry' : 'auto'}
            onChange={event => {
              const selected = event.target.value
              void run(async () => {
                await api(root + '/campaigns/' + encodeURIComponent(item.id) + '/bid-settings', 'PATCH',
                  { mode: selected === 'manual' ? 'manual' : 'auto', dry_run: selected !== 'auto' }, item.version)
                refresh()
              })
            }}>
            <option value="manual">Ручной</option><option value="dry">Dry Run</option>
            {cabinet.demo && <option value="auto">Авторежим</option>}
          </select></td></tr>)}
      </Table> : <Empty>Активных кампаний пока нет</Empty>}</Data>
    </Panel>
    <Panel title="Правила рекламы" action={!readOnly && <button className="button primary" onClick={onCreate}><CirclePlus size={16} /> Правило</button>}>
      <Data query={rules}>{data => data.items.length ? <Table dense headers={['Правило', 'Условие', 'Тип', 'Состояние', 'Действие']}>
        {data.items.map(item => <tr key={item.id}>
          <td><strong>{item.name}</strong><small>{item.category_id ?? item.campaign_id ?? 'Все кампании кабинета'}</small></td>
          <td>{item.conditions.map((cond, index) => <small key={index}>{metricNames[cond.metric]} {({ gt: '>', lt: '<', gte: '≥', lte: '≤', eq: '=' })[cond.op]} {cond.value}</small>)}</td>
          <td>{item.kind === 'bid' ? 'Ставка' : 'Алерт'}</td>
          <td><button className="button small" disabled={busy || readOnly} onClick={() => void run(async () => {
            await api(root + '/ad-rules/' + item.id, 'PATCH', { enabled: !item.enabled }, item.version); refresh()
          })}>{item.enabled ? 'Включено' : 'Отключено'}</button></td>
          <td>{!readOnly && <button className="text-button danger" disabled={busy} onClick={() => void run(async () => {
            await api(root + '/ad-rules/' + item.id, 'DELETE', undefined, item.version); refresh()
          })}>В архив</button>}</td>
        </tr>)}
      </Table> : <Empty>Добавьте правило для ставок или уведомлений</Empty>}</Data>
    </Panel>
  </>
}

function StockForm({ item, root, fixedWindow, onSaved }: { item: Item; root: string; fixedWindow: boolean; onSaved: () => void }) {
  const { busy, error, run } = useAction()
  return <form className="form" onSubmit={event => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const optional = (key: string) => form.get(key) || null
    void run(async () => {
      await api(root + '/inventory/' + encodeURIComponent(item.sku) + '/policy', 'PUT', {
        lookback_days: fixedWindow ? 14 : Number(form.get('lookback_days')), low_units: optional('low_units'), low_days: optional('low_days'),
        critical_units: optional('critical_units'), price_raise_pct: optional('price_raise_pct'), max_price: optional('max_price'),
        unit_cost: optional('unit_cost'), excess_days: optional('excess_days'),
      }); onSaved()
    })
  }}>
    <Field label="Себестоимость за единицу, ₽"><input className="field" name="unit_cost" type="number" min={0} step="0.01" defaultValue={item.unit_cost ?? ''} /></Field>
    {!fixedWindow && <Field label="Окно продаж"><select className="field" name="lookback_days" defaultValue={item.policy.lookback_days ?? 14}>
      {[7, 14, 30].map(days => <option value={days} key={days}>{days} дней</option>)}
    </select></Field>}
    <Field label="Порог избытка, дней"><input className="field" name="excess_days" type="number" min="0.01" step="0.01" defaultValue={item.excess_days_threshold} /></Field>
    <div className="form-row">
      <Field label="Мин. остаток, шт."><input className="field" name="low_units" type="number" min={0} defaultValue={item.policy.low_units ?? ''} /></Field>
      <Field label="Мин. запас, дни"><input className="field" name="low_days" type="number" min={0} step="0.01" defaultValue={item.policy.low_days ?? ''} /></Field>
    </div>
    <Field label="Критический остаток, шт."><input className="field" name="critical_units" type="number" min={0} defaultValue={item.policy.critical_units ?? ''} /></Field>
    <div className="form-row">
      <Field label="Подъём цены, %"><input className="field" name="price_raise_pct" type="number" min={0.01} max={100} step="0.01" defaultValue={item.policy.price_raise_pct ?? ''} /></Field>
      <Field label="Потолок цены, ₽"><input className="field" name="max_price" type="number" min={0} step="0.01" defaultValue={item.policy.max_price ?? ''} /></Field>
    </div>
    {error && <div className="error" role="alert">{error}</div>}<button className="button primary" disabled={busy}>Сохранить</button>
  </form>
}

function Inventory({ root, revision, refresh, fixedWindow }: { root: string; revision: number; refresh: () => void; fixedWindow: boolean }) {
  const readOnly = useContext(CabinetReadOnly)
  const [days, setDays] = useState(14)
  const [status, setStatus] = useState('')
  const [item, setItem] = useState<Item | null>(null)
  const query = useQuery<List<Item>>(root + '/inventory?days=' + days, revision)
  const headers = fixedWindow
    ? ['Товар', 'Остаток WB', 'К клиенту / от', 'Выкуп', 'Расч. остаток', 'Запас, дни', 'Порог', 'Статус', 'Настройки']
    : ['Товар', 'Остаток', 'Запас, дни', 'Розничная оценка', 'Капитал', 'Порог', 'Статус', 'Настройки']
  return <Panel title="Товары на складе" detail={fixedWindow ? 'Запас в днях по средним продажам за 14 дней' : 'Запас в днях и замороженный капитал'} action={<div className="toolbar">
    <select className="field compact" value={status} onChange={event => setStatus(event.target.value)} aria-label="Статус остатка">
      <option value="">Все статусы</option><option value="overstock">Избыток</option><option value="low">Мало</option><option value="critical">Критический</option>
      <option value="no_sales">Нет продаж</option>
    </select>
    {!fixedWindow && <select className="field compact" value={days} onChange={event => setDays(Number(event.target.value))} aria-label="Окно продаж">
      {[7, 14, 30].map(value => <option key={value} value={value}>{value} дней</option>)}
    </select>}
  </div>}>
    <Data query={query}>{data => {
      const items = data.items.filter(item => !status || (status === 'overstock' ? item.is_excess : item.status === status))
      return items.length ? <Table dense headers={readOnly ? headers.slice(0, -1) : headers}>
        {items.map(item => <tr key={item.sku} className={['low', 'critical'].includes(item.status) ? 'stock-low' : item.is_excess ? 'stock-excess' : undefined}>
          <td><strong>{item.name}</strong><small className="inline-detail">{item.sku} · {item.category}</small></td>
          {fixedWindow ? <>
            <td>{number(item.stock_wb)}</td><td>{number(item.in_way_to_client)} / {number(item.in_way_from_client)}</td>
            <td>{item.buyout_pct_14 == null ? '—' : `${number(item.buyout_pct_14)}%`}</td><td>{number(item.effective_stock)}</td>
          </> : <td>{number(item.stock)}</td>}
          <td>{number(item.coverage_days)}</td>
          {!fixedWindow && <><td>{money(item.retail_value)}</td><td>{money(item.capital)}</td></>}
          <td>{number(item.excess_days_threshold)} дн.</td>
          <td><Badge status={item.status} /></td>{!readOnly && <td><button className="text-button" onClick={() => setItem(item)}>Настроить</button></td>}
        </tr>)}
      </Table> : <Empty>По выбранным условиям товаров нет</Empty>
    }}</Data>
    {item && <Dialog title={item.name} onClose={() => setItem(null)}><StockForm item={item} root={root} fixedWindow={fixedWindow} onSaved={() => { setItem(null); refresh() }} /></Dialog>}
  </Panel>
}

function CompetitorForm({ root, onSaved }: { root: string; onSaved: (item: Competitor) => void }) {
  const { busy, error, run } = useAction()
  return <form className="form" onSubmit={event => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    void run(async () => {
      const reference = String(form.get('reference')).trim()
      const sku = /^\d+$/.test(reference) ? reference : reference.split(/[?#]/)[0].match(/(?:\/catalog\/(\d+)\/detail\.aspx|\/product\/(?:.*-)?(\d+)\/?)$/)?.slice(1).find(Boolean)
      if (!sku) throw new Error('Укажите артикул или ссылку на карточку')
      const item = await api<Competitor>(root + '/competitors', 'POST', {
        marketplace: form.get('marketplace'), external_sku: sku, change_pct: form.get('threshold'),
        change_rub: form.get('threshold_rub') || null,
      })
      onSaved(item)
    })
  }}>
    <Field label="Маркетплейс конкурента"><select className="field" name="marketplace"><option value="wildberries">Wildberries</option><option value="ozon">Ozon</option></select></Field>
    <Field label="Артикул или URL карточки"><input className="field" name="reference" required /></Field>
    <div className="form-row">
      <Field label="Порог, %"><input className="field" type="number" min={0} step="0.01" name="threshold" defaultValue={5} required /></Field>
      <Field label="Порог, ₽"><input className="field" type="number" min={0} step="0.01" name="threshold_rub" /></Field>
    </div>
    {error && <div className="error" role="alert">{error}</div>}<button className="button primary" disabled={busy}>Добавить конкурента</button>
  </form>
}

type BrowserPriceCheck = { attempted: number; saved: number; unavailable: number; reasons?: Record<string, number> }

function checkCompetitorsInBrowser(cabinetId: string, sku?: string): Promise<BrowserPriceCheck> {
  const requestId = window.crypto.randomUUID()
  return new Promise((resolve, reject) => {
    function finish() {
      window.clearTimeout(timeout)
      window.removeEventListener('message', receive)
    }
    let timeout = window.setTimeout(() => {
      finish()
      reject(new Error('Обновите расширение MarketOps и подключите эту вкладку.'))
    }, 2000)
    function receive(event: MessageEvent) {
      const message = event.data
      if (event.source !== window || event.origin !== location.origin || message?.type !== 'marketops:price-check-result'
          || message.requestId !== requestId) return
      if (message.accepted) {
        window.clearTimeout(timeout)
        timeout = window.setTimeout(() => {
          finish()
          reject(new Error('Расширение не завершило проверку. Проверьте состояние в его окне.'))
        }, 360_000)
        return
      }
      finish()
      if (message.result?.ok && message.result.summary) resolve(message.result.summary)
      else reject(new Error(message.result?.error ?? 'Расширение не вернуло результат проверки.'))
    }
    window.addEventListener('message', receive)
    window.postMessage({ type: sku ? 'marketops:check-card-price' : 'marketops:check-prices', requestId, cabinetId, sku }, location.origin)
  })
}

function Competitors({ root, cabinetId, revision, refresh }: { root: string; cabinetId: string; revision: number; refresh: () => void }) {
  const readOnly = useContext(CabinetReadOnly)
  const [captured, setCaptured] = useState(0)
  const query = useQuery<List<Competitor>>(root + '/competitors', revision + captured)
  useEffect(() => {
    const update = () => setCaptured(value => value + 1)
    document.addEventListener('marketops:browser-price-saved', update)
    return () => document.removeEventListener('marketops:browser-price-saved', update)
  }, [])
  const [selected, setSelected] = useState<Competitor | null>(null)
  const [removing, setRemoving] = useState<Competitor | null>(null)
  const [creating, setCreating] = useState(false)
  const { busy, error, run } = useAction()
  const [feedback, setFeedback] = useState('')
  const priceErrors: Record<string, string> = {
    storefront_blocked: 'WB ограничивает доступ к витрине',
    storefront_rate_limited: 'Лимит запросов WB',
    storefront_product_unavailable: 'Карточка недоступна в выбранном регионе',
    storefront_price_unavailable: 'На витрине нет цены',
    storefront_unavailable: 'Витрина WB временно недоступна',
  }
  function competitorAdded(item: Competitor) {
    setCreating(false)
    refresh()
    if (item.marketplace !== 'wildberries') {
      setFeedback('Конкурент добавлен.')
      return
    }
    setFeedback(`Конкурент ${item.external_sku} добавлен. Проверяем цену в Chrome…`)
    void run(async () => {
      try {
        const result = await checkCompetitorsInBrowser(cabinetId, item.external_sku)
        if (result.saved) {
          setFeedback(`Карточка ${item.external_sku}: цена и доступные сведения сохранены.`)
          refresh()
        } else {
          setFeedback(result.reasons?.blocked ? 'Конкурент добавлен. WB ограничил доступ к карточке.'
            : 'Конкурент добавлен. Chrome не увидел цену. Откройте карточку WB и выберите размер, если требуется.')
        }
      } catch (error) {
        setFeedback(`Конкурент добавлен. ${error instanceof Error ? error.message : 'Проверьте подключение расширения Chrome.'}`)
      }
    })
  }
  return <Panel title="Цены конкурентов" action={!readOnly && <div className="toolbar">
    <a className="button" href="/downloads/chrome" target="_blank" rel="noopener">Скачать расширение Chrome</a>
    <button className="button" disabled={busy || !(query.value?.items.some(item => item.marketplace === 'wildberries'))} onClick={() => void run(async () => {
      setFeedback('Проверка в Chrome…')
      try {
        const result = await checkCompetitorsInBrowser(cabinetId)
        const blocked = result.reasons?.blocked
        setFeedback(`Проверено: ${result.attempted}. Сохранено цен: ${result.saved}. Без цены: ${result.unavailable}.${blocked ? ` WB ограничил доступ к ${blocked} карточкам.` : ''}`)
      } catch (error) {
        setFeedback('')
        throw error
      }
      refresh()
    })}><RefreshCw size={15} /> Проверить цены</button>
    <button className="button primary" disabled={busy} onClick={() => setCreating(true)}><CirclePlus size={16} /> Конкурент</button>
  </div>}>
    {!readOnly && <div hidden data-marketops-cabinet={cabinetId} data-marketops-browser-prices="" />}
    {!readOnly && <details className="finance-note">
      <summary>Как сохранить цену из Chrome</summary>
      <ol>
        <li>Распакуйте ZIP. В Chrome откройте <code>chrome://extensions</code>, включите режим разработчика и загрузите папку с файлом <code>manifest.json</code>.</li>
        <li>Откройте этот раздел в отдельной вкладке, нажмите на иконку расширения и выберите «Подключить вкладку MarketOps».</li>
        <li>На карточке WB нажмите «Считать и сохранить цену» или включите «Проверять список раз в час». Для проверки по расписанию оставьте Chrome запущенным.</li>
      </ol>
    </details>}
    {feedback && <div className="finance-note" role="status">{feedback}</div>}
    {error && !selected && !removing && <div className="error" role="alert">{error}</div>}
    <Data query={query}>{data => data.items.length ? <Table dense headers={['Карточка', 'Бренд', 'Название товара', 'Цена до скидки', 'Цена без кошелька', 'С WB Кошельком', 'Источник и статус', 'Действие']}>
      {data.items.map(item => {
        const priceFor = (kind: string) => {
          const browserPrice = item.browser_prices?.[kind]
          const other = item.prices[kind]
          return other?.source === 'manual' && (!browserPrice || other.observed_at > browserPrice.observed_at)
            ? other : browserPrice ?? other
        }
        const currentPrice = priceFor('discounted')
        const walletPrice = item.browser_prices?.wallet
        const latest = walletPrice && (!currentPrice || walletPrice.observed_at > currentPrice.observed_at)
          ? walletPrice : currentPrice
        const status = latest?.source === 'wb_browser' ? 'Chrome'
          : latest?.source === 'manual' || item.marketplace !== 'wildberries' ? 'Внесено вручную'
          : item.price_check?.error ? priceErrors[item.price_check.error] ?? item.price_check.error
          : item.price_check ? 'Витрина WB · Москва' : 'Ожидает проверки'
        const observed = latest?.observed_at ?? item.price_check?.at
        return <tr key={item.id}><td><a href={item.url} target="_blank" rel="noreferrer">{item.external_sku}<ArrowUpRight size={13} /></a><small>{item.marketplace}</small></td>
          <td>{item.brand || '—'}</td><td>{item.name || 'Не получено'}</td><td>{preciseMoney(priceFor('regular')?.price)}</td><td>{preciseMoney(currentPrice?.price)}</td>
          <td>{preciseMoney(walletPrice?.price)}</td>
          <td>{status}{observed && <small>{timeFormat.format(new Date(observed))}</small>}</td>
          <td>{!readOnly && <div className="toolbar">
            <button className="text-button" onClick={() => setSelected(item)}>Внести цену</button>
            <button className="text-button danger" onClick={() => setRemoving(item)}>Удалить</button>
          </div>}</td>
        </tr>
      })}
    </Table> : <Empty>Добавьте карточку конкурента по артикулу или ссылке</Empty>}</Data>
    {creating && <Dialog title="Добавить конкурента" onClose={() => setCreating(false)}>
      <CompetitorForm root={root} onSaved={competitorAdded} />
    </Dialog>}
    {removing && <Dialog title="Удалить конкурента" onClose={() => setRemoving(null)}>
      <div className="form">
        <p>Карточка {removing.external_sku} и её история цен будут удалены из кабинета.</p>
        <div className="toolbar">
          <button className="button" disabled={busy} onClick={() => setRemoving(null)}>Отмена</button>
          <button className="button primary" disabled={busy} onClick={() => void run(async () => {
            await api(root + '/competitors/' + encodeURIComponent(removing.id), 'DELETE')
            setRemoving(null)
            setFeedback('Конкурент удалён.')
            refresh()
          })}>Удалить конкурента</button>
        </div>
        {error && <div className="error" role="alert">{error}</div>}
      </div>
    </Dialog>}
    {selected && <Dialog title="Цена конкурента" onClose={() => setSelected(null)}><form className="form" onSubmit={event => {
      event.preventDefault()
      const data = new FormData(event.currentTarget)
      void run(async () => {
        await api(root + '/competitors/' + encodeURIComponent(selected.id) + '/samples', 'POST',
          { price: data.get('price'), price_kind: data.get('price_kind') })
        setSelected(null); refresh()
      })
    }}>
      <Field label="Вид цены"><select className="field" name="price_kind"><option value="regular">Обычная</option><option value="discounted">Со скидкой</option></select></Field>
      <Field label="Цена, ₽"><input className="field" type="number" min={0} step="0.01" name="price" autoFocus required /></Field>
      {error && <div className="error" role="alert">{error}</div>}<button className="button primary" disabled={busy}>Сохранить</button>
    </form></Dialog>}
  </Panel>
}

function Abc({ root, revision }: { root: string; revision: number }) {
  const [metric, setMetric] = useState('net_revenue')
  const query = useQuery<List<AbcRow>>(root + '/reports/abc?metric=' + metric, revision)
  return <Panel title="Вклад товаров" detail="За последние 30 дней" action={<select className="field" value={metric} aria-label="Показатель ABC" onChange={event => setMetric(event.target.value)}>
    {['net_revenue', 'margin_rub', 'orders_units'].map(key => <option value={key} key={key}>{metricNames[key]}</option>)}
  </select>}>
    <Data query={query}>{response => response.items.length ? <Table dense headers={['Товар', 'Категория', 'Группа', metricNames[metric], 'Доля']}>
      {response.items.map(row => <tr key={row.sku}><td><strong>{row.name}</strong><small>{row.sku}</small></td><td>{row.category}</td>
        <td><span className={`abc abc-${row.group ?? 'unknown'}`}>{row.group ?? '—'}</span></td><td>{metricValue(metric, row.value)}</td>
        <td><div className="share"><span>{row.share_pct == null ? '—' : `${number(row.share_pct)}%`}</span><i style={{ width: `${Number(row.share_pct ?? 0)}%` }} /></div></td></tr>)}
    </Table> : <Empty>Загрузите данные продаж для классификации товаров</Empty>}</Data>
  </Panel>
}

function closedPeriod(timezone: string, days: number) {
  const fmt = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' })
  const end = new Date(fmt.format(new Date()) + 'T12:00:00Z')
  end.setUTCDate(end.getUTCDate() - 1)
  const start = new Date(end)
  start.setUTCDate(start.getUTCDate() - (days - 1))
  return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) }
}

function Pnl({ root, timezone, revision }: { root: string; timezone: string; revision: number }) {
  const [range, setRange] = useState(() => closedPeriod(timezone, 90))
  const [draft, setDraft] = useState(range)
  const [category, setCategory] = useState('')
  const [sku, setSku] = useState('')
  const products = useQuery<List<Item>>(root + '/inventory', revision)
  const query = useQuery<List<{ month: string; status: string; source?: string; metrics: Record<string, string | null> }>>(
    root + '/reports/pnl?' + new URLSearchParams({ date_from: range.from, date_to: range.to, ...(category ? { category_id: category } : {}), ...(sku ? { sku } : {}) }), revision)
  const categories = Array.from(new Set(products.value?.items.map(item => item.category)))
  const settlement = query.value?.items.some(row => row.source === 'wb_finance')
  const keys = settlement
    ? ['sales_revenue', 'returns', 'net_revenue', 'payout', 'logistics', 'storage', 'acceptance', 'penalties',
      'deductions', 'adjustments', 'cogs', 'margin_rub']
    : ['sales_revenue', 'returns', 'net_revenue', 'cogs', 'commissions', 'logistics', 'storage', 'acceptance', 'penalties', 'ad_spend', 'margin_rub']
  return <Panel title="Прибыли и убытки"
    detail={settlement ? 'Маржа после удержаний маркетплейса, без себестоимости' : 'Помесячная разбивка'}
    action={<div className="toolbar">
    <select className="field" value={category} aria-label="Категория P&L" onChange={event => { setCategory(event.target.value); setSku('') }}>
      <option value="">Все категории</option>{categories.map(name => <option key={name}>{name}</option>)}
    </select>
    <select className="field" value={sku} aria-label="Товар P&L" onChange={event => setSku(event.target.value)}>
      <option value="">Все товары</option>{products.value?.items.filter(item => !category || item.category === category).map(item => <option key={item.sku} value={item.sku}>{item.name}</option>)}
    </select>
  </div>}>
    <form className="finance-filters" onSubmit={event => { event.preventDefault(); setRange(draft) }}>
      <Field label="С даты"><input className="field" type="date" value={draft.from} max={draft.to}
        onChange={event => setDraft(value => ({ ...value, from: event.target.value }))} required /></Field>
      <Field label="По дату"><input className="field" type="date" value={draft.to} min={draft.from}
        onChange={event => setDraft(value => ({ ...value, to: event.target.value }))} required /></Field>
      <button className="button primary">Показать</button>
      <span className="muted pnl-selection">{financeDate(range.from)} — {financeDate(range.to)}</span>
    </form>
    <Data query={query}>{report => report.items.length ? <Table headers={['Статья', ...report.items.map(row => row.month)]}>
      {keys.map(key =>
        <tr key={key}><td><strong>{key === 'margin_rub' ? 'Маржа после удержаний' : metricNames[key]}</strong></td>
          {report.items.map(row => <td key={row.month}>{key === 'margin_rub' ? marginValue(row.metrics[key], row.metrics.margin_pct) : metricValue(key, row.metrics[key])}</td>)}</tr>)}
    </Table> : <Empty>Финансовые данные пока отсутствуют</Empty>}</Data>
  </Panel>
}

type FinanceOperation = {
  id: string; date: string; sku: string | null; operation?: string | null; report_id?: string | null
  document_type?: string | null; product_name?: string | null; seller_sku?: string | null; category: string
  payment_processing?: string | null
  units_net: number; gross_revenue: string; returns: string; payout: string; withholdings: string; settlement: string
  acquiring: string; logistics: string; storage: string; acceptance: string; penalties: string; deductions: string
  adjustments: string; details?: Record<string, string>
}
type FinanceOperationsData = {
  items: FinanceOperation[]; operations: string[]; groups: { operation: string; count: number; settlement: string }[]; total: number; page_size: number
  date_from: string; date_to: string; first_date: string | null; last_date: string | null
}

const financeDetailNames: Record<string, string> = {
  ppvzSalesCommission: 'Комиссия с продажи', ppvzReward: 'Вознаграждение ПВЗ',
  cashbackAmount: 'Баллы лояльности', cashbackDiscount: 'Компенсация скидки за баллы',
  cashbackCommissionChange: 'Коррекция комиссии по баллам', rebillLogisticCost: 'Возмещение логистики',
  installmentCofinancingAmount: 'Софинансирование рассрочки',
}
const preciseMoney = (value?: string | null) => value == null ? '—' : `${number(value)} ₽`
const financeDate = (day: string) => day.split('-').reverse().join('.')

type BalanceBoundary = {
  value: string | null
  source: 'missing_opening' | 'missing_history' | 'confirmed' | 'calculated'
  anchor_date: string | null
}

type FinanceBalanceData = {
  opening: BalanceBoundary
  closing: BalanceBoundary
  movements: Record<string, string | null>
  finance_complete: boolean
  has_movements: boolean
  reconciliation_difference: string | null
  payouts: { date: string; amount: string }[]
  current_wb: { current: string; for_withdraw: string; observed_at: string } | null
}

type BalanceEdit = { kind: 'opening' | 'payout'; date: string; amount: string }

function nextCalendarDay(day: string) {
  const date = new Date(day + 'T12:00:00Z')
  date.setUTCDate(date.getUTCDate() + 1)
  return date.toISOString().slice(0, 10)
}

function BalanceStatement({ root, range, revision, refresh, ready }: {
  root: string; range: { from: string; to: string }; revision: number; refresh: () => void; ready: boolean
}) {
  const dates = new URLSearchParams({ date_from: range.from, date_to: range.to })
  const query = useQuery<FinanceBalanceData>(root + '/finance-balance?' + dates, revision)
  const [edit, setEdit] = useState<BalanceEdit | null>(null)
  const { busy, error, run } = useAction()
  const sourceNames: Record<BalanceBoundary['source'], string> = {
    missing_opening: 'Нужно исходное сальдо', missing_history: 'Нужно загрузить историю',
    confirmed: 'Подтверждено вручную', calculated: 'Расчёт по внесённым выплатам',
  }

  function boundary(label: string, date: string, checkpoint: string, result: BalanceBoundary) {
    return <tr className="balance-boundary">
      <td><strong>{label}</strong><small className="inline-detail">{financeDate(date)}</small></td>
      <td className="number-cell"><strong>{preciseMoney(result.value)}</strong></td>
      <td><div className="balance-source">{sourceNames[result.source]}
        {ready && <button type="button" className="text-button" onClick={() => setEdit({
          kind: 'opening', date: checkpoint, amount: result.source === 'confirmed' ? result.value ?? '' : '',
        })}>{result.source === 'confirmed' ? 'Уточнить' : 'Указать'}</button>}
      </div></td>
    </tr>
  }

  return <div className="balance-statement">
    <Data query={query}>{data => <>
      <div className="finance-note finance-tools">
        <div>
          <h2>Баланс взаиморасчётов</h2>
          {data.current_wb && <p>Текущий баланс WB {preciseMoney(data.current_wb.current)} · Доступно к выводу {preciseMoney(data.current_wb.for_withdraw)} · {timeFormat.format(new Date(data.current_wb.observed_at))}</p>}
        </div>
        {ready && <button className="button small" onClick={() => setEdit({ kind: 'payout', date: range.to,
          amount: data.payouts.find(item => item.date === range.to)?.amount ?? '',
        })}><CirclePlus size={15} /> Внести выплату</button>}
      </div>
      <Table dense headers={['Статья', 'Сальдо / оборот', 'Сверка']}>
        {boundary('Сальдо на начало периода', range.from, range.from, data.opening)}
        {[
          ['accruals', 'Начислено к перечислению'], ['reversals', 'Сторно начислений и возвраты'],
          ['withholdings', 'Удержания WB'], ['adjustments', 'Доплаты и корректировки'],
          ['payouts', 'Внесённые выплаты'],
        ].map(([key, label]) => <tr key={key}><td>{label}</td>
          <td className="number-cell">{preciseMoney(data.has_movements || data.finance_complete ? data.movements[key] : null)}</td>
          <td>{key === 'payouts' && data.payouts.length ? `${data.payouts.length} дн.` : '—'}</td>
        </tr>)}
        <tr className="balance-turnover"><td><strong>Изменение за период по учтённым операциям</strong></td>
          <td className="number-cell"><strong>{preciseMoney(data.has_movements || data.finance_complete ? data.movements.change : null)}</strong></td>
          <td>{data.finance_complete ? 'Финотчёт загружен' : 'Финотчёт загружен частично'}</td></tr>
        {boundary('Сальдо на конец периода', range.to, nextCalendarDay(range.to), data.closing)}
        {data.reconciliation_difference != null && Number(data.reconciliation_difference) !== 0 &&
          <tr><td>Разница сверки</td><td className="number-cell">{preciseMoney(data.reconciliation_difference)}</td><td>По подтверждённым сальдо</td></tr>}
      </Table>
      <p className="finance-note">Выплаты в расчёте берутся из внесённых сумм. Текущий баланс WB относится к моменту синхронизации.</p>
      {!!data.payouts.length && <details className="finance-note">
        <summary>Внесённые выплаты за период</summary>
        {data.payouts.map(item => <div className="balance-payout" key={item.date}>
          <span>{financeDate(item.date)} · {preciseMoney(item.amount)}</span>
          {ready && <button className="text-button" onClick={() => setEdit({ kind: 'payout', date: item.date, amount: item.amount })}>Уточнить</button>}
        </div>)}
      </details>}
    </>}</Data>
    {edit && <Dialog title={edit.kind === 'opening' ? 'Подтверждённое сальдо' : 'Выплата от WB'} onClose={() => setEdit(null)}>
      <form className="form" onSubmit={event => {
        event.preventDefault()
        void run(async () => {
          await api(root + '/finance-balance/' + edit.kind, 'PUT', { date: edit.date, amount: edit.amount })
          setEdit(null)
          refresh()
        })
      }}>
        <p className="muted">{edit.kind === 'opening'
          ? 'Введите остаток на начало указанного дня. Для сальдо на конец периода используется начало следующего дня.'
          : 'Введите сумму всех выплат за эту дату. При повторном сохранении сумма за день обновится.'}</p>
        <Field label="Дата"><input className="field" type="date" value={edit.date} required onChange={event => setEdit({ ...edit, date: event.target.value })} /></Field>
        <Field label="Сумма, ₽"><input className="field" type="number" step="0.01" value={edit.amount}
          min={edit.kind === 'payout' ? '0' : undefined} required onChange={event => setEdit({ ...edit, amount: event.target.value })} /></Field>
        {error && <div className="error" role="alert">{error}</div>}
        <button className="button primary" disabled={busy}>Сохранить</button>
      </form>
    </Dialog>}
  </div>
}

type FinanceLoad = {
  id: string; date_from: string; date_to: string; next_date: string
  total_days: number; done_days: number; rows_received: number; status: 'queued' | 'running' | 'waiting' | 'failed' | 'complete'
  segment_from: string | null; segment_to: string | null
  calendar_month?: string; already_loaded?: boolean
  error: string | null; error_code: string | null; next_attempt_at: string; updated_at: string
}
const loadingStates = { queued: 'В очереди', running: 'Загружается', waiting: 'Ожидает повтора', failed: 'Ошибка', complete: 'Загружено' }

const lostGoodsLabels = {
  acceptance_gap: 'Расхождение после приёмки', acceptance_delayed: 'Приёмка затянулась',
  insufficient: 'Недостаточно данных о приёмке', in_progress: 'Ожидается завершение',
  return_delayed: 'Возврат задерживается', ready: 'Готов к выдаче', expired: 'Истёк срок хранения',
}
type LostGoodsScan = {
  date_from: string; date_to: string; wait_days: number; status: keyof typeof loadingStates
  processed: number; total: number | null; error: string | null; next_attempt_at: string; updated_at: string
}
type LostGoodsItem = {
  id: string; reference: string; sku: string; seller_sku?: string | null; barcode?: string | null; size?: string | null
  date: string | null; days: number | null; status: keyof typeof lostGoodsLabels
  declared?: number; accepted?: number | null; corrected?: number; gap?: number | null
  wb_status?: string | null; expires?: string | null; sticker?: string | null
}

function LostGoods({ root, cabinet, revision }: { root: string; cabinet: Cabinet; revision: number }) {
  const readOnly = useContext(CabinetReadOnly)
  const [source, setSource] = useState<'supplies' | 'returns'>('supplies')
  const [range, setRange] = useState(() => closedPeriod(cabinet.timezone, 30))
  const [days, setDays] = useState('7')
  const [page, setPage] = useState(1)
  const [poll, setPoll] = useState(0)
  const { busy, error, run } = useAction()
  const supported = cabinet.marketplace === 'wildberries' && !cabinet.demo
  const route = root + '/lost-goods'
  const query = useQuery<List<LostGoodsItem> & { scan: LostGoodsScan | null; total: number; size: number }>(
    supported ? route + '?' + new URLSearchParams({ source, page: String(page) }) : null, revision + poll)
  const scan = query.value?.scan
  const active = scan && (scan.status === 'queued' || scan.status === 'running' || scan.status === 'waiting')
  useEffect(() => {
    if (!active) return
    const timer = window.setInterval(() => setPoll(value => value + 1), 4000)
    return () => window.clearInterval(timer)
  }, [active])
  const supply = source === 'supplies'
  return <Panel title="Расхождения по товарам">
    {supported ? <>
      <form className="finance-filters" onSubmit={event => {
        event.preventDefault()
        void run(async () => {
          const params = new URLSearchParams({ source, date_from: range.from, date_to: range.to, wait_days: days })
          await api(route + '/sync?' + params, 'POST', {})
          setPage(1)
          setPoll(value => value + 1)
        })
      }}>
        <Field label="Проверка"><select className="field" aria-label="Проверка" value={source} onChange={event => {
          setSource(event.target.value === 'returns' ? 'returns' : 'supplies'); setPage(1)
        }}><option value="supplies">Приёмка поставок FBW</option><option value="returns">Возвраты продавцу</option></select></Field>
        {!readOnly && <>
          <Field label="С даты"><input className="field" type="date" value={range.from} max={range.to} required onChange={event => setRange({ ...range, from: event.target.value })} /></Field>
          <Field label="По дату"><input className="field" type="date" value={range.to} min={range.from} required onChange={event => setRange({ ...range, to: event.target.value })} /></Field>
          <Field label="Порог задержки, дн."><input className="field" type="number" value={days} min={1} max={90} required onChange={event => setDays(event.target.value)} /></Field>
          <button className="button primary" disabled={busy || Boolean(active) || query.loading && !query.value}><RefreshCw size={16} /> Проверить данные WB</button>
        </>}
      </form>
      <p className="finance-note muted">{supply
        ? 'Сравниваем заявленное и принятое количество с учётом количества по акту корректировки. Расхождение по данным WB требует проверки документов поставки.'
        : 'Показываем активные возвраты продавцу без отметки о выдаче. Готовность к выдаче и истечение срока хранения отображаются отдельно.'}</p>
      {error && <div className="error" role="alert">{error}</div>}
      <Data query={query}>{data => data.scan ? <>
        <div className="finance-note" role="status">
          {financeDate(data.scan.date_from)} — {financeDate(data.scan.date_to)} · {loadingStates[data.scan.status]}
          {data.scan.total != null && ` · ${data.scan.processed} / ${data.scan.total} ${supply ? 'поставок' : 'записей WB'}`}
          {data.scan.status === 'complete' && ` · строк: ${data.total}`}
          {data.scan.status === 'waiting' && ` · следующая попытка ${timeFormat.format(new Date(data.scan.next_attempt_at))}`}
          {active && data.scan.total != null && data.scan.total > 0 && <progress value={data.scan.processed} max={data.scan.total} aria-label="Прогресс проверки" />}
        </div>
        {data.scan.error && <div className="error" role="alert">{data.scan.error}</div>}
        {data.items.length > 0 ? <Table dense headers={['Артикул WB', supply ? 'Поставка' : 'Возврат', 'Дата', 'Дней',
          ...(supply ? ['Заявлено', 'Принято', 'По акту', 'Расхождение'] : []), 'Статус']}>
          {data.items.map(item => <tr key={item.id}>
            <td><strong>{item.sku}</strong><small>{[item.seller_sku, item.barcode, item.size].filter(Boolean).join(' · ')}</small></td>
            <td>{item.reference}{item.sticker && item.sticker !== item.reference && <small>Стикер {item.sticker}</small>}</td>
            <td className="nowrap">{item.date ? financeDate(item.date) : '—'}</td><td>{item.days ?? '—'}</td>
            {supply && <><td>{item.declared}</td><td>{item.accepted ?? '—'}</td><td>{item.corrected ?? '—'}</td><td>{item.gap ?? '—'}</td></>}
            <td className={['acceptance_gap', 'acceptance_delayed', 'return_delayed', 'expired'].includes(item.status) ? 'load-error' : undefined}>
              {lostGoodsLabels[item.status]}{item.wb_status && <small>{item.wb_status}</small>}
              {item.expires && <small>Срок хранения {financeDate(item.expires)}</small>}
            </td>
          </tr>)}
        </Table> : data.scan.status === 'complete' && <Empty>{supply ? 'Расхождений по проверенным поставкам нет' : 'Активных незакрытых возвратов за период нет'}</Empty>}
        {data.total > data.size && <div className="finance-pagination pagination">
          <button className="button small" disabled={page <= 1} onClick={() => setPage(page - 1)}>Назад</button>
          <span>{page} / {Math.ceil(data.total / data.size)}</span>
          <button className="button small" disabled={page * data.size >= data.total} onClick={() => setPage(page + 1)}>Далее</button>
        </div>}
      </> : <Empty>{readOnly ? 'Проверка ещё не запускалась' : 'Выберите период до 31 дня и запустите проверку'}</Empty>}</Data>
    </> : <Empty>Подключите реальный кабинет Wildberries для проверки</Empty>}
  </Panel>
}

function FinanceLoadStatus({ root, revision, refresh }: { root: string; revision: number; refresh: () => void }) {
  const readOnly = useContext(CabinetReadOnly)
  const [poll, setPoll] = useState(0)
  const query = useQuery<List<FinanceLoad>>(root + '/finance-operations/loads', poll + revision)
  const { error, busy, run } = useAction()
  const previous = useRef(new Map<string, number>())
  const hasSnapshot = useRef(false)
  const active = query.value?.items.some(job => ['queued', 'running', 'waiting'].includes(job.status)) ?? false
  useEffect(() => {
    if (!active) return
    const timer = window.setInterval(() => setPoll(value => value + 1), 4000)
    return () => window.clearInterval(timer)
  }, [active])
  useEffect(() => {
    if (!query.value) return
    let changed = false
    for (const job of query.value.items) {
      const done = previous.current.get(job.id)
      if (hasSnapshot.current && job.done_days > (done ?? 0)) changed = true
      previous.current.set(job.id, job.done_days)
    }
    hasSnapshot.current = true
    if (changed) refresh()
  }, [query.value, refresh])
  return <section className="finance-loads">
    <h2>Загрузка периодов из WB</h2>
    {error && <div className="error" role="alert">{error}</div>}
    <Data query={query}>{data => data.items.length ? <Table dense headers={['Период', 'Прогресс', 'Статус', 'Действие']}>
      {data.items.map(job => <tr key={job.id}>
        <td className="nowrap">{job.calendar_month && <strong>{job.calendar_month} · </strong>}{financeDate(job.date_from)} — {financeDate(job.date_to)}</td>
        <td className="load-progress">
          <progress aria-label={`Прогресс загрузки ${job.date_from} — ${job.date_to}`} max={job.total_days} value={job.done_days} />
          <small>{job.done_days} / {job.total_days} дн. · строк WB: {intFormat.format(job.rows_received)}</small>
        </td>
        <td><strong className={job.status === 'failed' ? 'load-error' : undefined}>{job.already_loaded ? 'Уже загружен' : loadingStates[job.status]}</strong>
          {job.status === 'running' && job.segment_from && job.segment_to &&
            <small>{financeDate(job.segment_from)} — {financeDate(job.segment_to)}</small>}
          {job.error && <small className="load-error">{job.error}{job.error_code === 'invalid_credentials' &&
            <> <a href="#settings">Настройки токена</a></>}</small>}
          {job.status === 'waiting' && <small>Следующая попытка · {timeFormat.format(new Date(job.next_attempt_at))}</small>}
        </td>
        <td>{!readOnly && job.status === 'failed' && <button className="button small" disabled={busy} onClick={() => void run(async () => {
          await api(root + '/finance-operations/loads/' + job.id + '/retry', 'POST', {})
          setPoll(value => value + 1)
        })}>Повторить</button>}</td>
      </tr>)}
    </Table> : <p className="muted">Выберите даты и запустите фоновую загрузку.</p>}</Data>
  </section>
}

type FinanceAct = {
  id: string; filename: string; date_from: string; date_to: string
  opening: string; closing: string; debit: string; credit: string
}
type ActComparison = FinanceAct & {
  finance_complete: boolean; act_change: string; api_change: string | null; difference: string | null
  opening_in_marketops: string | null; closing_in_marketops: string | null
  matched_report_numbers: number; total_report_numbers: number
  missing_report_numbers: string[]
}

function FinanceActs({ root, revision, refresh, chooseRange }: {
  root: string; revision: number; refresh: () => void; chooseRange: (act: FinanceAct) => void
}) {
  const readOnly = useContext(CabinetReadOnly)
  const list = useQuery<List<FinanceAct>>(root + '/finance-acts', revision)
  const [selected, setSelected] = useState('')
  const { busy, error, run } = useAction()
  const current = selected || list.value?.items[0]?.id
  const act = useQuery<ActComparison>(current ? root + '/finance-acts/' + current : null, revision)
  return <section className="finance-loads">
    <h2>Акты сверки WB</h2>
    {!readOnly && <form className="toolbar" onSubmit={event => {
      event.preventDefault()
      const form = event.currentTarget
      const file = new FormData(form).get('act')
      if (!(file instanceof File) || !file.size) return
      void run(async () => {
        const saved = await api<FinanceAct>(root + '/finance-acts?' + new URLSearchParams({ filename: file.name }), 'POST', file)
        setSelected(saved.id); chooseRange(saved); refresh(); form.reset()
      })
    }}>
      <Field label="Акт сверки (PDF или ZIP)"><input className="field" name="act" type="file" accept=".pdf,.zip" required /></Field>
      <button className="button primary" disabled={busy}>{busy ? 'Читаем акт…' : 'Загрузить акт и сверить'}</button>
    </form>}
    {error && <div className="error" role="alert">{error}</div>}
    <Data query={list}>{data => data.items.length > 0 && <Field label="Сохранённый акт">
      <select className="field" value={current} onChange={event => setSelected(event.target.value)}>
        {data.items.map(item => <option key={item.id} value={item.id}>{item.filename}</option>)}
      </select>
    </Field>}</Data>
    <Data query={act}>{result => <>
      <p className="finance-note">{financeDate(result.date_from)} — {financeDate(result.date_to)} · {result.finance_complete ? 'Период загружен' : 'Ожидаем загрузки всех месяцев'}</p>
      <Table dense headers={['Показатель','По акту WB','В MarketOps']}>
        <tr><td>Сальдо на начало</td><td>{preciseMoney(result.opening)}</td><td>{preciseMoney(result.opening_in_marketops)}</td></tr>
        <tr><td>Оборот по дебету WB</td><td>{preciseMoney(result.debit)}</td><td>—</td></tr>
        <tr><td>Оборот по кредиту WB</td><td>{preciseMoney(result.credit)}</td><td>—</td></tr>
        <tr><td>Сальдо на конец</td><td>{preciseMoney(result.closing)}</td><td>{preciseMoney(result.closing_in_marketops)}</td></tr>
        <tr><td>Изменение за период</td><td>{preciseMoney(result.act_change)}</td><td>{preciseMoney(result.api_change)}</td></tr>
        {result.difference != null && <tr><td>Разница по движению</td><td colSpan={2}>{preciseMoney(result.difference)}</td></tr>}
      </Table>
      <p className="finance-note">Совпавшие номера отчётов о продажах: {result.matched_report_numbers} из {result.total_report_numbers}. В движении MarketOps учитываются финансовый отчёт API и внесённые выплаты. Акт может также включать УПД и банковские документы.</p>
      {!!result.missing_report_numbers.length && <details className="finance-group">
        <summary>Отчёты из акта, которых нет в выбранном периоде API</summary>
        <p>{result.missing_report_numbers.join(', ')}</p>
      </details>}
      <button type="button" className="button small" onClick={() => chooseRange(result)}>Показать операции за период акта</button>
    </>}</Data>
  </section>
}

function FinanceOperationGroup({ label, count, settlement, path, revision, show }: {
  label: string; count: number; settlement: string; path: string; revision: number; show: (row: FinanceOperation) => void
}) {
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState(1)
  const query = useQuery<FinanceOperationsData>(open ? path + '&page=' + page : null, revision)
  return <details className="finance-group" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{label || 'Операция WB'} <span className="muted">{intFormat.format(count)} опер. · итог {preciseMoney(settlement)}</span></summary>
    <Data query={query}>{data => <>
      <Table dense headers={['Дата', 'Операция', 'Артикул WB', 'Реализация / возврат', 'К перечислению', 'Удержания', 'Итог']}>
        {data.items.map(row => <tr key={row.id}>
          <td className="nowrap">{financeDate(row.date)}</td>
          <td><button className="text-button" onClick={() => show(row)}>{row.operation ?? row.document_type ?? 'Операция WB'}</button></td>
          <td>{row.sku ?? '—'}{row.seller_sku && <small className="inline-detail">{row.seller_sku}</small>}</td>
          <td>{preciseMoney(Number(row.returns) ? `-${row.returns}` : row.gross_revenue)}</td>
          <td>{preciseMoney(row.payout)}</td><td>{preciseMoney(row.withholdings)}</td><td>{preciseMoney(row.settlement)}</td>
        </tr>)}
      </Table>
      {data.total > data.page_size && <div className="finance-pagination">
        <button className="button small" disabled={page === 1} onClick={() => setPage(value => value - 1)}>Назад</button>
        <span>{page} / {Math.ceil(data.total / data.page_size)}</span>
        <button className="button small" disabled={page * data.page_size >= data.total} onClick={() => setPage(value => value + 1)}>Далее</button>
      </div>}
    </>}</Data>
  </details>
}

function FinanceOperations({ root, cabinet, revision, refresh }: { root: string; cabinet: Cabinet; revision: number; refresh: () => void }) {
  const readOnly = useContext(CabinetReadOnly)
  const [range, setRange] = useState(() => closedPeriod(cabinet.timezone, 30))
  const [draftFrom, setDraftFrom] = useState(range.from)
  const [draftTo, setDraftTo] = useState(range.to)
  const [operation, setOperation] = useState('')
  const [sku, setSku] = useState('')
  const [feedback, setFeedback] = useState('')
  const [current, setCurrent] = useState<FinanceOperation | null>(null)
  const { busy, error, run } = useAction()
  const dates = new URLSearchParams({ date_from: range.from, date_to: range.to })
  const params = new URLSearchParams(dates)
  if (operation) params.set('operation', operation)
  if (sku) params.set('sku', sku)
  const download = '/api/v1' + root + '/finance-operations/export.xlsx?' + params.toString()
  params.set('grouped', 'true')
  const query = useQuery<FinanceOperationsData>(root + '/finance-operations?' + params, revision)
  const ready = cabinet.marketplace === 'wildberries' && !cabinet.demo

  return <Panel title="Операции Wildberries" detail="Детализация финансового отчёта по дате операции"
    action={ready && <a className="button" href={download}>Скачать Excel</a>}>
    <form className="finance-filters" onSubmit={event => {
      event.preventDefault()
      const form = new FormData(event.currentTarget)
      const filters = { from: draftFrom, to: draftTo }
      setRange(filters); setSku(String(form.get('sku') || '').trim()); setOperation(''); setFeedback('')
    }}>
      <Field label="С даты"><input className="field" type="date" value={draftFrom} max={draftTo} required onChange={event => setDraftFrom(event.target.value)} /></Field>
      <Field label="По дату"><input className="field" type="date" value={draftTo} min={draftFrom} required onChange={event => setDraftTo(event.target.value)} /></Field>
      <Field label="Артикул WB"><input className="field" name="sku" inputMode="numeric" placeholder="Все товары" /></Field>
      <button className="button primary">Показать</button>
      {ready && !readOnly && <button className="button" type="button" disabled={busy || !draftFrom || !draftTo || draftFrom > draftTo}
        onClick={() => void run(async () => {
          setFeedback('')
          const requested = new URLSearchParams({ date_from: draftFrom, date_to: draftTo })
          const jobs = await api<List<FinanceLoad>>(root + '/finance-operations/sync?' + requested, 'POST', {})
          setFeedback(`Месяцев в периоде: ${jobs.items.length}. Уже загружено: ${jobs.items.filter(job => job.status === 'complete').length}.`)
          refresh()
        })}><CloudUpload size={16} /> Загрузить период из WB</button>}
    </form>
    {ready && <FinanceActs root={root} revision={revision} refresh={refresh} chooseRange={act => {
      setDraftFrom(act.date_from); setDraftTo(act.date_to); setRange({ from: act.date_from, to: act.date_to }); setOperation(''); setSku('')
    }} />}
    {ready && <FinanceLoadStatus root={root} revision={revision} refresh={refresh} />}
    {ready && <BalanceStatement root={root} range={range} revision={revision} refresh={refresh} ready={!readOnly} />}
    {(error || feedback) && <div className={error ? 'error' : 'finance-note'} role={error ? 'alert' : 'status'}>{error || feedback}</div>}
    <Data query={query}>{data => <>
      <div className="finance-note finance-tools">
        <span>{data.first_date && data.last_date ? `В базе: ${financeDate(data.first_date)} – ${financeDate(data.last_date)} · ` : ''}Операций по фильтру: {intFormat.format(data.total)}</span>
        <div className="toolbar">
          <select className="field compact" aria-label="Тип операции" value={operation} onChange={event => { setOperation(event.target.value) }}>
            <option value="">Все операции</option>{data.operations.map(name => <option key={name}>{name}</option>)}
          </select>

        </div>
      </div>
      {data.groups.length ? data.groups.map(group => {
        const scope = new URLSearchParams(dates)
        if (sku) scope.set('sku', sku)
        scope.set('operation', group.operation)
        const path = root + '/finance-operations?' + scope
        return <FinanceOperationGroup key={path} label={group.operation} count={group.count} settlement={group.settlement} path={path} revision={revision} show={setCurrent} />
      }) : <Empty>{ready ? 'Нет операций за выбранный период' : 'Детализация доступна для подключённого кабинета Wildberries'}</Empty>}
    </>}</Data>
    {current && <Dialog title={current.operation ?? 'Финансовая операция'} onClose={() => setCurrent(null)}>
      <dl className="details finance-detail">
        <div><dt>Дата</dt><dd>{financeDate(current.date)}</dd></div>
        <div><dt>Номер операции</dt><dd>{current.id}</dd></div>
        {current.report_id && <div><dt>Отчёт WB</dt><dd>{current.report_id}</dd></div>}
        {current.document_type && <div><dt>Тип документа</dt><dd>{current.document_type}</dd></div>}
        {current.payment_processing && <div><dt>Тип обработки платежа</dt><dd>{current.payment_processing}</dd></div>}
        {current.sku && <div><dt>Товар</dt><dd>{current.product_name ?? current.sku}</dd></div>}
        {current.units_net !== 0 && <div><dt>Штук</dt><dd>{number(current.units_net)}</dd></div>}
        {Object.entries({
          gross_revenue: 'Реализация', returns: 'Возврат', payout: 'К перечислению', acquiring: 'Эквайринг',
          logistics: 'Логистика', storage: 'Хранение', acceptance: 'Приёмка', penalties: 'Штрафы',
          deductions: 'Прочие удержания', adjustments: 'Доплаты', settlement: 'Итог операции',
        }).filter(([key]) => key === 'settlement' || Number(current[key as keyof FinanceOperation])).map(([key, label]) =>
          <div key={key}><dt>{label}</dt><dd>{preciseMoney(current[key as keyof FinanceOperation] as string)}</dd></div>)}
        {Object.entries(current.details ?? {}).map(([key, value]) =>
          <div key={key}><dt>{financeDetailNames[key] ?? key}</dt><dd>{preciseMoney(value)}</dd></div>)}
      </dl>
    </Dialog>}
  </Panel>
}

type SheetRisk = 'shortage' | 'excess'
type SheetGroup = { label: string; count: number; totals: Record<string, number>; risks: Record<SheetRisk, number> }
type SheetSchema = { columns: string[]; fields: Record<string, number> }
type SheetSummaryData = SheetSchema & {
  configured: boolean; url: string | null; synced_at: string | null; error: string | null
  articles: SheetGroup[]; total_articles: number; article_page_size: number
  accounts: string[]; statuses: string[]; total: number; horizon: string
}
type SheetPage<T> = { items: T[]; total: number; page_size: number }
type SheetRow = { cells: string[]; risk: SheetRisk | null }

const supplyTotals = ['stock', 'in_transit', 'needed', 'ship', 'produce']
const supplyRiskNames = { shortage: 'Нехватка', excess: 'Излишек' } as const

function sheetHeaderLines(label: string) {
  const words = label.trim().split(/\s+/)
  if (label.length <= 12 || words.length < 2) return [label]
  if (words.length === 2) return words
  let best = [words[0], words[1], words.slice(2).join(' ')]
  let width = Math.max(...best.map(line => line.length))
  for (let first = 1; first < words.length - 1; first++) {
    for (let second = first + 1; second < words.length; second++) {
      const candidate = [words.slice(0, first), words.slice(first, second), words.slice(second)].map(part => part.join(' '))
      const longest = Math.max(...candidate.map(line => line.length))
      if (longest < width) {
        best = candidate
        width = longest
      }
    }
  }
  return best
}

function SheetGroupRow({ group, schema, open, toggle }: {
  group: SheetGroup; schema: SheetSchema; open: boolean; toggle: () => void
}) {
  const totals = new Map(supplyTotals.map(key => [schema.fields[key], group.totals[key]]))
  const labelSpan = Math.min(5, ...totals.keys())
  return <tr className="sheet-article-row">
    <th scope="row" colSpan={labelSpan}>
      <button className="sheet-toggle" aria-expanded={open} onClick={toggle}>
        <ChevronDown size={14} aria-hidden="true" />{group.label}
      </button>
      <span className="muted sheet-count">{intFormat.format(group.count)} поз.</span>
      {(Object.keys(supplyRiskNames) as SheetRisk[]).map(risk => group.risks[risk] > 0 &&
        <span key={risk} className={'sheet-risk sheet-risk-' + risk}>{supplyRiskNames[risk]} {intFormat.format(group.risks[risk])}</span>)}
    </th>
    {schema.columns.slice(labelSpan).map((_, index) =>
      <td key={index}>{totals.has(index + labelSpan) ? number(totals.get(index + labelSpan)) : ''}</td>)}
  </tr>
}

function SheetPagination({ page, total, size, change, columns }: {
  page: number; total: number; size: number; change: (page: number) => void; columns: number
}) {
  return total > size && <tr><td colSpan={columns}><div className="sheet-pagination finance-pagination">
    <button className="button small" disabled={page === 1} onClick={() => change(page - 1)}>Назад</button>
    <span>{page} / {Math.ceil(total / size)}</span>
    <button className="button small" disabled={page * size >= total} onClick={() => change(page + 1)}>Далее</button>
  </div></td></tr>
}

function SheetRequestRow({ query, columns }: { query: { error: string; loading: boolean; value: unknown }; columns: number }) {
  if (query.error) return <tr><td colSpan={columns} role="alert">{query.error}</td></tr>
  if (query.loading && !query.value) return <tr><td colSpan={columns} role="status">Загрузка…</td></tr>
  return null
}

function SheetArticle({ group, path, schema, revision, open, toggle }: {
  group: SheetGroup; path: string; schema: SheetSchema; revision: number; open: boolean; toggle: () => void
}) {
  const [page, setPage] = useState(1)
  const query = useQuery<SheetPage<SheetRow>>(open ? path + '&' + new URLSearchParams({ article: group.label, page: String(page) }) : null, revision)
  return <>
    <SheetGroupRow group={group} schema={schema} open={open} toggle={toggle} />
    {open && <SheetRequestRow query={query} columns={schema.columns.length} />}
    {open && query.value && <>
      {query.value.items.map((row, index) => <tr key={index} className={row.risk ? 'sheet-data-risk-' + row.risk : undefined}>
        {schema.columns.map((_, column) => {
          const value = row.cells[column] || '—'
          return <td key={column} title={value}>
            <span className="sheet-cell">{value}</span>
            {column === schema.fields.status && row.risk &&
              <span className={'sheet-risk sheet-risk-' + row.risk}>{supplyRiskNames[row.risk]}</span>}
          </td>
        })}
      </tr>)}
      <SheetPagination page={page} total={query.value.total} size={query.value.page_size} change={setPage} columns={schema.columns.length} />
    </>}
  </>
}

function sheetColumnWidths(schema: SheetSchema) {
  const special = new Map([
    [schema.fields.cabinet, 78], [schema.fields.article, 74], [schema.fields.name, 132],
    [schema.fields.barcode, 90], [schema.fields.key, 108], [schema.fields.status, 95],
  ])
  return schema.columns.map((label, index) => special.get(index) ??
    Math.max(48, Math.min(96, 8 + 6 * Math.max(...sheetHeaderLines(label).map(line => line.length)))))
}

function SheetSummary({ root, revision, refresh }: { root: string; revision: number; refresh: () => void }) {
  const readOnly = useContext(CabinetReadOnly)
  const [search, setSearch] = useState('')
  const [account, setAccount] = useState('')
  const [status, setStatus] = useState('')
  const [showColumnFilters, setShowColumnFilters] = useState(false)
  const [columnDraft, setColumnDraft] = useState<Record<number, string>>({})
  const [columnFilters, setColumnFilters] = useState<Record<number, string>>({})
  const [page, setPage] = useState(1)
  const [poll, setPoll] = useState(0)
  const [expandAll, setExpandAll] = useState(false)
  const [groupOverrides, setGroupOverrides] = useState<Set<string>>(() => new Set())
  const lastScrollLeft = useRef(0)
  const restoreTableScroll = useCallback((element: HTMLDivElement | null) => {
    if (element) element.scrollLeft = lastScrollLeft.current
  }, [])
  const route = root + '/sheet-summary'
  const filters = new URLSearchParams({ query: search, account, status, group_by_article: 'true' })
  for (const [column, value] of Object.entries(columnFilters)) {
    if (value.trim()) filters.append('column_filter', column + ':' + value.trim())
  }
  const articlePath = route + '?' + filters
  const report = useQuery<SheetSummaryData>(articlePath + '&page=' + page, revision + poll)
  const { busy, error, run } = useAction()
  const data = report.value
  const widths = data ? sheetColumnWidths(data) : []
  const groups = data?.articles ?? []
  const isGroupOpen = (group: SheetGroup) => groupOverrides.has(group.label) ? !expandAll : expandAll
  const allOpen = groups.length > 0 && groups.every(isGroupOpen)
  const partlyOpen = !allOpen && groups.some(isGroupOpen)
  function toggleGroup(label: string) {
    setGroupOverrides(previous => {
      const next = new Set(previous)
      if (next.has(label)) next.delete(label)
      else next.add(label)
      return next
    })
  }
  function applyColumnFilters(values: Record<number, string>) {
    setColumnFilters(values)
    setPage(1)
  }
  const configured = data?.configured
  useEffect(() => {
    if (!configured) return
    function refreshVisible() {
      if (document.visibilityState === 'visible') setPoll(value => value + 1)
    }
    const timer = window.setInterval(refreshVisible, 60_000)
    document.addEventListener('visibilitychange', refreshVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refreshVisible)
    }
  }, [configured])
  const rowsRevision = revision + (data?.synced_at ? new Date(data.synced_at).getTime() : 0)
  return <Panel title="Свод поставок WB"
    detail={data?.synced_at ? `Данные из Google Sheets · ${timeFormat.format(new Date(data.synced_at))}` : undefined}
    action={!readOnly && data?.configured && <button className="button" disabled={busy} onClick={() => void run(async () => {
      const result = await api<{ error: string | null }>(route + '/sync', 'POST', {})
      refresh()
      if (result.error) throw new Error(result.error)
    })}><RefreshCw size={16} /> Синхронизировать таблицу</button>}>
    {!readOnly && data && <details className="finance-note" open={!data.configured || undefined}>
      <summary>{data.configured ? 'Источник Google Sheets' : 'Подключить Google Sheets'}</summary>
      <form className="toolbar sheet-source" onSubmit={event => {
        event.preventDefault()
        const url = String(new FormData(event.currentTarget).get('url') ?? '').trim()
        void run(async () => {
          await api(route, 'PUT', { url })
          refresh()
        })
      }}>
        <Field label="Ссылка на вкладку «Свод»"><input key={data.url} name="url" className="field" type="url" required defaultValue={data.url ?? ''} /></Field>
        <button className="button primary" disabled={busy}>{data.configured ? 'Обновить источник' : 'Подключить'}</button>
      </form>
    </details>}
    {(error || data?.error) && <div className="error" role="alert">{error || data?.error}</div>}
    <Data query={report}>{value => value.configured ? <>
      <form className="toolbar finance-note" onSubmit={event => {
        event.preventDefault()
        setSearch(String(new FormData(event.currentTarget).get('search') ?? '').trim())
        setPage(1)
      }}>
        <input name="search" className="field" type="search" aria-label="Поиск по своду" placeholder="Артикул, баркод или товар" />
        <button className="button small">Найти</button>
        <select className="field" aria-label="Кабинет в таблице" value={account} onChange={event => { setAccount(event.target.value); setPage(1) }}>
          <option value="">Все кабинеты таблицы</option>{value.accounts.map(name => <option key={name}>{name}</option>)}
        </select>
        <select className="field" aria-label="Статус поставки" value={status} onChange={event => { setStatus(event.target.value); setPage(1) }}>
          <option value="">Все статусы</option>{value.statuses.map(name => <option key={name}>{name}</option>)}
        </select>
        <button type="button" className="button small" aria-expanded={showColumnFilters}
          onClick={() => setShowColumnFilters(!showColumnFilters)}>Фильтры по столбцам</button>
        {showColumnFilters && <>
          <button type="button" className="button small" onClick={() => applyColumnFilters(columnDraft)}>Применить фильтры</button>
          <button type="button" className="button small" onClick={() => { setColumnDraft({}); applyColumnFilters({}) }}>Сбросить фильтры</button>
          <span className="muted">Например, <code>!=0</code> скрывает нули</span>
        </>}
      </form>
      <div className="finance-note sheet-caption">
        <label className="check">
          <input type="checkbox" checked={allOpen} disabled={!value.articles.length}
            ref={input => { if (input) input.indeterminate = partlyOpen }}
            onChange={event => { setExpandAll(event.target.checked); setGroupOverrides(new Set()) }} />
          {allOpen ? 'Свернуть все' : 'Развернуть все'}
        </label>
        <span>{intFormat.format(value.total)} позиций{value.horizon && ` · ${value.horizon}`}</span>
        <span className="sheet-risk sheet-risk-shortage">Нехватка</span>
        <span className="sheet-risk sheet-risk-excess">Излишек</span>
      </div>
      {value.columns.length ? <div className="table-wrap supply-table-wrap" role="region" aria-label="Свод поставок"
        tabIndex={0} ref={restoreTableScroll} onScroll={event => { lastScrollLeft.current = event.currentTarget.scrollLeft }}>
        <table className="dense-table supply-table" style={{ width: widths.reduce((sum, width) => sum + width, 0) }}>
          <colgroup>{widths.map((width, index) => <col key={index} style={{ width }} />)}</colgroup>
          <thead>
            <tr>{value.columns.map((label, index) => <th scope="col" key={index} title={label}>
              {sheetHeaderLines(label).map((line, position) => <span key={position}>{line}</span>)}
            </th>)}</tr>
            {showColumnFilters && <tr className="sheet-column-filters">
              {value.columns.map((label, index) => <td key={index}><input className="field" type="search" maxLength={120}
                aria-label={`Фильтр: ${label}`} placeholder="Фильтр" value={columnDraft[index] ?? ''}
                onChange={event => setColumnDraft(previous => ({ ...previous, [index]: event.target.value }))}
                onKeyDown={event => { if (event.key === 'Enter') applyColumnFilters(columnDraft) }} /></td>)}
            </tr>}
          </thead>
          <tbody>
            {value.articles.length ? value.articles.map(group => <SheetArticle key={group.label + '?' + filters}
              group={group} path={articlePath} schema={value} revision={rowsRevision}
              open={isGroupOpen(group)} toggle={() => toggleGroup(group.label)} />)
              : <tr><td colSpan={value.columns.length}>По выбранным условиям позиций нет</td></tr>}
            <SheetPagination page={page} total={value.total_articles} size={value.article_page_size} change={setPage} columns={value.columns.length} />
          </tbody>
        </table>
      </div> : <Empty>По выбранным условиям позиций нет</Empty>}
    </> : <Empty>Таблица ещё не подключена к кабинету</Empty>}</Data>
  </Panel>
}

function Audit({ root, revision }: { root: string; revision: number }) {
  const [source, setSource] = useState('')
  const [cursor, setCursor] = useState<string | null>(null)
  const [selected, setSelected] = useState<Event | null>(null)
  const [days, setDays] = useState(7)
  const query = useQuery<List<Event> & { next_cursor: string | null }>(root + '/audit-events?' + new URLSearchParams({
    ...(source ? { source } : {}), ...(cursor ? { cursor } : {}),
  }), revision)
  const canCompare = selected?.sku && ['applied', 'observed'].includes(selected.outcome)
  const impact = useQuery<Impact>(canCompare ? root + '/audit-events/' + encodeURIComponent(selected!.id) + '/impact?days=' + days : null, revision)
  return <Panel title="История изменений" action={<select className="field" value={source} aria-label="Источник события" onChange={event => { setSource(event.target.value); setCursor(null) }}>
    <option value="">Все источники</option>{['user', 'automation', 'marketplace_sync'].map(key => <option key={key} value={key}>{statusNames[key]}</option>)}
  </select>}>
    <Data query={query}>{data => data.items.length ? <>
      <Table headers={['Событие', 'Объект', 'Источник', 'Время (МСК)', 'Результат']}>
        {data.items.map(item => <tr key={item.id}><td><button className="text-button" onClick={() => { setSelected(item); setDays(7) }}>{statusNames[item.action] ?? item.action}</button></td>
          <td>{item.entity_id}</td><td>{statusNames[item.source] ?? item.source}</td><td>{timeFormat.format(new Date(item.occurred_at))}</td><td><Badge status={item.outcome} /></td></tr>)}
      </Table>
      {(cursor || data.next_cursor) && <div className="pagination">
        {cursor && <button className="button small" onClick={() => setCursor(null)}>К началу</button>}
        {data.next_cursor && <button className="button small" onClick={() => setCursor(data.next_cursor)}>Далее <ArrowRight size={14} /></button>}
      </div>}
    </> : <Empty>Журнал пока пуст</Empty>}</Data>
    {selected && <Dialog title={statusNames[selected.action] ?? selected.action} onClose={() => setSelected(null)}>
      <div className="form">{selected.action === 'bid_changed' ? <>
        <p className="muted">Кампания {selected.entity_id} · {timeFormat.format(new Date(selected.occurred_at))}</p>
        <Table dense headers={['До', 'После']}>
          <tr>{[selected.snapshot_before, selected.snapshot_after].map((snapshot, index) =>
            <td key={index}>{snapshot.bid == null ? 'Нет данных о ставке' : preciseMoney(String(snapshot.bid))}</td>)}</tr>
        </Table>
      </> : <div className="form-row snapshots">
        <div><strong>До</strong><pre>{JSON.stringify(selected.snapshot_before, null, 2)}</pre></div>
        <div><strong>После</strong><pre>{JSON.stringify(selected.snapshot_after, null, 2)}</pre></div>
      </div>}
      {canCompare && <><Field label="Период сравнения"><select className="field" value={days} onChange={event => setDays(Number(event.target.value))}><option value={3}>3 дня</option><option value={7}>7 дней</option></select></Field>
        <Data query={impact}>{data => <><Badge status={data.status} /><Table headers={['Показатель', 'До', 'После', 'Изменение']}>
          {Object.entries(data.metrics).map(([key, metric]) => <tr key={key}><td>{metricNames[key]}</td><td>{metricValue(key, metric.previous_value)}</td>
            <td>{metricValue(key, metric.value)}</td><td><Delta metric={metric} /></td></tr>)}
        </Table></>}</Data></>}
      </div>
    </Dialog>}
  </Panel>
}

type NoticePreferences = { digest_enabled: boolean; metrics: string[]; events: string[]; include_delta: boolean }
type NoticeBuilderData = {
  settings: NoticePreferences; metrics: Record<string, string>; events: Record<string, string>; preview: string; digest_time: string
}

function NotificationBuilder({ root, data, navigate }: { root: string; data: NoticeBuilderData; navigate: (page: Page) => void }) {
  const [draft, setDraft] = useState(data.settings)
  const [preview, setPreview] = useState(data.preview)
  const [feedback, setFeedback] = useState('')
  const [dirty, setDirty] = useState(false)
  const { busy, error, run } = useAction()
  const invalid = draft.digest_enabled && draft.metrics.length === 0
  function update(change: Partial<NoticePreferences>) {
    setDraft(value => ({ ...value, ...change }))
    setDirty(true); setFeedback('')
  }
  function choice(field: 'metrics' | 'events', key: string, included: boolean) {
    const current = new Set(draft[field])
    if (included) current.add(key)
    else current.delete(key)
    update({ [field]: Object.keys(data[field]).filter(item => current.has(item)) })
  }

  return <Panel title="Конструктор уведомлений" action={<button className="text-button" onClick={() => navigate('settings')}>
    Настройка Telegram <ArrowRight size={15} />
  </button>}>
    <form className="form notice-builder" onSubmit={event => {
      event.preventDefault()
      void run(async () => {
        const result = await api<{ settings: NoticePreferences; preview: string }>(root + '/notification-preferences', 'PUT', draft)
        setDraft(result.settings); setPreview(result.preview); setDirty(false); setFeedback('Настройки сохранены.')
      })
    }}>
      <div className="notice-options">
        <fieldset>
          <legend>Ежедневная сводка</legend>
          <label className="check"><input type="checkbox" checked={draft.digest_enabled} onChange={event => update({ digest_enabled: event.target.checked })} />
            Отправлять сводку в {data.digest_time}</label>
          <div className="notice-metrics">
            {Object.entries(data.metrics).map(([key, label]) => <label key={key} className="check">
              <input type="checkbox" checked={draft.metrics.includes(key)} onChange={event => choice('metrics', key, event.target.checked)} /> {label}
            </label>)}
          </div>
          <label className="check"><input type="checkbox" checked={draft.include_delta} onChange={event => update({ include_delta: event.target.checked })} />
            Добавлять сравнение с предыдущим днём</label>
        </fieldset>
        <fieldset>
          <legend>Алерты</legend>
          <p className="muted">Изменения отправляются при ближайшей проверке. Список алертов приходит отдельным сообщением после ежедневной сводки.</p>
          {Object.entries(data.events).map(([key, label]) => <label key={key} className="check">
            <input type="checkbox" checked={draft.events.includes(key)} onChange={event => choice('events', key, event.target.checked)} /> {label}
          </label>)}
        </fieldset>
      </div>
      <div className="notice-preview">
        <h3>Предпросмотр сводки</h3>
        {dirty && <span className="muted">Настройки изменены</span>}
        <pre>{preview || 'Выберите показатели сводки.'}</pre>
        <button className="button small" type="button" disabled={busy || invalid} onClick={() => void run(async () => {
          const result = await api<{ preview: string }>(root + '/notification-preferences/preview', 'POST', draft)
          setPreview(result.preview)
        })}>Обновить предпросмотр</button>
      </div>
      {(error || invalid) && <div className="error notice-footer" role="alert">{error || 'Выберите хотя бы один показатель сводки.'}</div>}
      {feedback && <div className="success notice-footer" role="status">{feedback}</div>}
      <button className="button primary notice-footer" disabled={busy || invalid}>Сохранить настройки</button>
    </form>
  </Panel>
}

function Notifications({ root, revision, navigate }: { root: string; revision: number; navigate: (page: Page) => void }) {
  const readOnly = useContext(CabinetReadOnly)
  const builder = useQuery<NoticeBuilderData>(readOnly ? null : root + '/notification-preferences', revision)
  const query = useQuery<List<Notice>>(root + '/notifications', revision)
  return <>
    <Data query={builder}>{data => <NotificationBuilder root={root} data={data} navigate={navigate} />}</Data>
    <Panel title="Отправки и алерты"><Data query={query}>{data => data.items.length ? <Table headers={['Сообщение', 'Время (МСК)', 'Статус']}>
      {data.items.map(item => <tr key={item.id}><td className="message-cell">{item.text}</td><td>{timeFormat.format(new Date(item.created_at))}</td><td><Badge status={item.status} /></td></tr>)}
    </Table> : <Empty>Новые алерты и сводки появятся здесь</Empty>}</Data></Panel>
  </>
}

const streamNames: Record<string, string> = {
  demo: 'Демо', advertising: 'Реклама', catalog: 'Каталог', orders: 'Заказы', sales: 'Продажи и возвраты',
  finance: 'Финансовый отчёт', balance: 'Текущий баланс WB', prices: 'Цены', stocks: 'Остатки на складах WB', seller_stocks: 'Остатки на своих складах',
  funnel: 'Корзины', buyout: 'Процент выкупа', bids: 'Ставки кампаний',
}
const streamErrors: Record<string, string> = {
  invalid_credentials: 'Проверьте доступ токена к разделу WB', provider_rate_limited: 'Лимит запросов WB, повтор запланирован',
  provider_unavailable: 'WB временно недоступен', provider_rejected_request: 'WB отклонил запрос',
  provider_invalid_response: 'Не удалось прочитать ответ WB',
}

type TelegramStatus = { chat_id: string | null; chat_ids?: string[]; token_configured: boolean; digest_time: string }

function TelegramPanel({ root, timezone }: { root: string; timezone: string }) {
  const [revision, setRevision] = useState(0)
  const [token, setToken] = useState('')
  const [chat, setChat] = useState<string | null>(null)
  const [schedule, setSchedule] = useState<string | null>(null)
  const [choices, setChoices] = useState<{ id: string; title: string }[]>([])
  const [feedback, setFeedback] = useState('')
  const status = useQuery<TelegramStatus>(root + '/telegram', revision)
  const { busy, error, run } = useAction()
  const currentChat = chat ?? status.value?.chat_ids?.join('\n') ?? status.value?.chat_id ?? ''
  const chatIds = currentChat.split(/[\s,;]+/).filter(Boolean)
  function addChat(id: string) {
    if (id && !chatIds.includes(id)) setChat([...chatIds, id].join('\n'))
  }
  return <Panel title="Telegram" detail="Ежедневная сводка и алерты по правилам">
    <ol className="telegram-guide">
      <li>Создайте бота через <a href="https://t.me/BotFather" target="_blank" rel="noreferrer">@BotFather</a> и скопируйте токен.</li>
      <li>Напишите боту <strong>/start</strong>. Для группы добавьте бота и отправьте команду в группе.</li>
      <li>Добавьте получателей. Каждый получатель должен сначала отправить боту <strong>/start</strong>.</li>
    </ol>
    <form className="form" onSubmit={event => {
      event.preventDefault()
      void run(async () => {
        setFeedback('')
        await api(root + '/telegram', 'PUT', { chat_ids: chatIds, bot_token: token.trim() || null, digest_time: schedule ?? status.value?.digest_time ?? '09:00' })
        setToken(''); setFeedback('Настройки сохранены'); setRevision(value => value + 1)
      })
    }}>
      <Field label="Токен бота"><input className="field" type="password" value={token}
        onChange={event => setToken(event.target.value)} autoComplete="new-password"
        placeholder={status.value?.token_configured ? 'Токен уже настроен' : 'Токен от BotFather'} /></Field>
      <div className="form-row">
        <Field label="Получатели · ID чатов"><textarea className="field" rows={3} value={currentChat}
          placeholder="Один ID на строку" onChange={event => setChat(event.target.value)} required /></Field>
        <Field label={`Сводка ежедневно · ${timezone}`}><input className="field" type="time"
          value={schedule ?? status.value?.digest_time ?? '09:00'} onChange={event => setSchedule(event.target.value)} required /></Field>
      </div>
      {choices.length > 0 && <Field label="Добавить найденный чат"><select className="field" value="" onChange={event => addChat(event.target.value)}>
        <option value="">Выберите чат</option>{choices.map(item => <option value={item.id} key={item.id} disabled={chatIds.includes(item.id)}>{item.title} · {item.id}</option>)}
      </select></Field>}
      {(error || status.error) && <div className="error" role="alert">{error || status.error}</div>}
      {feedback && <span className="success" role="status">{feedback}</span>}
      <div className="toolbar">
        <button type="button" className="button" disabled={busy || (!token && !status.value?.token_configured)} onClick={() => void run(async () => {
          setFeedback('')
          const data = await api<List<{ id: string; title: string }>>(root + '/telegram/chats', 'POST', { bot_token: token.trim() || null })
          setChoices(data.items)
          if (data.items.length === 1) addChat(data.items[0].id)
          if (!data.items.length) setFeedback('Чаты не найдены. Напишите боту /start и повторите поиск.')
        })}>Найти чат</button>
        <button className="button primary" disabled={busy}>Сохранить</button>
        <button type="button" className="button" disabled={busy || !status.value?.chat_id || !status.value?.token_configured} onClick={() => void run(async () => {
          setFeedback('')
          const result = await api<{ status: string; deliveries?: Record<string, string> }>(root + '/telegram/test', 'POST', {})
          const deliveries = Object.entries(result.deliveries ?? {})
          const missing = deliveries.filter(([, value]) => value !== 'sent').map(([id]) => id)
          if (missing.length) throw new Error(`Тест доставлен: ${deliveries.length - missing.length} из ${deliveries.length}. Проверьте чаты: ${missing.join(', ')}.`)
          setFeedback(deliveries.length ? `Тест отправлен в ${deliveries.length} чатов` : 'Тестовое сообщение отправлено')
        })}>Отправить тест</button>
      </div>
    </form>
  </Panel>
}

function WildberriesToken({ root }: { root: string }) {
  const [saved, setSaved] = useState(false)
  const { busy, error, run } = useAction()
  return <details className="credentials-edit">
    <summary>Заменить токен Wildberries</summary>
    <form className="form" onSubmit={event => {
      event.preventDefault()
      const form = event.currentTarget
      const data = new FormData(form)
      void run(async () => {
        setSaved(false)
        await api(root + '/credentials/wb_token', 'PUT', { wb_token: String(data.get('token')).trim() })
        form.reset()
        setSaved(true)
      })
    }}>
      <Field label="Новый токен WB"><input className="field" name="token" type="password" required autoComplete="new-password" /></Field>
      {error && <div className="error" role="alert">{error}</div>}
      {saved && <div className="success" role="status">Токен обновлён. Можно повторить загрузку.</div>}
      <button className="button small" disabled={busy}>Сохранить токен</button>
    </form>
  </details>
}

function CabinetAccess({ root }: { root: string }) {
  const [revision, setRevision] = useState(0)
  const query = useQuery<List<User>>(root + '/viewers', revision)
  const { busy, error, run } = useAction()
  return <Panel title="Доступ к кабинету" detail="Добавьте зарегистрированного пользователя по логину. Ему будут доступны данные для просмотра.">
    <form className="form" onSubmit={event => {
      event.preventDefault()
      const form = event.currentTarget
      void run(async () => {
        await api(root + '/viewers', 'POST', { name: new FormData(form).get('name') })
        form.reset()
        setRevision(value => value + 1)
      })
    }}>
      <Field label="Логин пользователя"><input className="field" name="name" required minLength={3} maxLength={64} /></Field>
      <button className="button primary" disabled={busy}>Открыть доступ</button>
      {error && <div className="error" role="alert">{error}</div>}
    </form>
    <Data query={query}>{data => data.items.length > 0 && <Table dense headers={['Пользователь', 'Доступ', 'Действие']}>
      {data.items.map(user => <tr key={user.id}><td>{user.name}</td><td>Просмотр</td>
        <td><button className="text-button danger" disabled={busy} onClick={() => void run(async () => {
          await api(root + '/viewers/' + encodeURIComponent(user.id), 'DELETE')
          setRevision(value => value + 1)
        })}>Закрыть доступ</button></td></tr>)}
    </Table>}</Data>
  </Panel>
}

function Settings({ cabinet, root, revision, refresh }: { cabinet: Cabinet; root: string; revision: number; refresh: () => void }) {
  const readOnly = useContext(CabinetReadOnly)
  const imports = useAction()
  const [feedback, setFeedback] = useState('')
  const status = useQuery<Cabinet>(root + '/sync-status', revision)
  return <div className="settings-grid">
    <Panel title="Подключение"><dl className="details">
      <div><dt>Маркетплейс</dt><dd>{skipMarketNames[cabinet.marketplace]}</dd></div>
      <div><dt>Часовой пояс</dt><dd>{cabinet.timezone}</dd></div>
      <div><dt>Статус</dt><dd><Badge status={cabinet.status} /></dd></div>
      <div><dt>Последний импорт</dt><dd>{cabinet.last_sync_at ? timeFormat.format(new Date(cabinet.last_sync_at)) : '—'}</dd></div>
      {cabinet.sync_error && <div><dt>Ошибка</dt><dd>{cabinet.sync_error}</dd></div>}
    </dl>{!readOnly && !cabinet.demo && cabinet.marketplace === 'wildberries' && <WildberriesToken root={root} />}</Panel>
    {!cabinet.demo && cabinet.marketplace === 'wildberries' &&
      <Panel title="Автообновление Wildberries">
        <Data query={status}>{data => <dl className="details">{data.streams.map(key => {
          const stream = data.stream_statuses?.[key]
          const updated = key === 'advertising' ? data.last_sync_at : stream?.synced_at
          return <div key={key}><dt>{streamNames[key] ?? key}</dt><dd>
            {stream?.error ? streamErrors[stream.error] ?? stream.error
              : updated ? timeFormat.format(new Date(updated)) : 'Ожидает загрузки'}
          </dd></div>
        })}</dl>}</Data>
      </Panel>}
    {!readOnly && <><CabinetAccess root={root} />
    <TelegramPanel root={root} timezone={cabinet.timezone} />
    <Panel title="Импорт данных" detail="Загрузите JSON с дневными метриками, товарами или кампаниями">
      <form className="form" onSubmit={event => {
        event.preventDefault()
        const data = new FormData(event.currentTarget)
        void imports.run(async () => {
          setFeedback('')
          const file = data.get('batch')
          if (!(file instanceof File) || !file.size) throw new Error('Выберите JSON-файл')
          if (file.size > 4_000_000) throw new Error('Размер файла превышает 4 МБ')
          const result = await api<{ counts: Record<string, number> }>(root + '/imports', 'POST', JSON.parse(await file.text()))
          setFeedback(`Импортировано записей: ${Object.values(result.counts).reduce((a, b) => a + b, 0)}`)
          refresh()
        })
      }}>
        <Field label="Файл импорта"><input className="field" type="file" name="batch" accept=".json,application/json" required /></Field>
        {imports.error && <div className="error" role="alert">{imports.error}</div>}
        {feedback && <span className="success">{feedback}</span>}
        <div className="toolbar"><button className="button primary" disabled={imports.busy}><CloudUpload size={17} /> Загрузить</button><a href="/docs" className="text-button" target="_blank" rel="noreferrer">Схема данных <ArrowUpRight size={14} /></a></div>
      </form>
    </Panel></>}
  </div>
}

function Auth({ onAuth, sessionLost }: { onAuth: (user: User) => void; sessionLost: boolean }) {
  const [register, setRegister] = useState(false)
  const { busy, error, run } = useAction()
  async function signIn(path: string, body: unknown) {
    await api<User>(path, 'POST', body)
    try {
      onAuth(await api<User>('/auth/me'))
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        throw new Error('Браузер не сохранил сессию. Откройте MarketOps в отдельной вкладке и войдите снова.')
      }
      throw error
    }
  }
  return <main className="auth-shell">
    <section className="auth-home">
      <Logo />
      <div className="auth-copy"><h1>Кабинеты маркетплейсов<br />в одном окне</h1><p>Продажи, реклама, остатки и прибыль Wildberries и Ozon.</p>
        <button className="button primary" disabled={busy} onClick={() => void run(() => signIn('/auth/demo', {}))}>
          Открыть демо <ArrowRight size={17} />
        </button>
      </div>
      <div className="auth-markets"><span className="market-icon wb">W</span> Wildberries <span className="market-icon oz">O</span> Ozon</div>
    </section>
    <section className="auth-form"><div>
      <h2>{register ? 'Новый аккаунт' : 'Вход в MarketOps'}</h2>
      {sessionLost && <p className="error" role="status">Сессия закончилась. Войдите снова, чтобы подключить кабинет.</p>}
      <form className="form" onSubmit={event => {
        event.preventDefault()
        const data = new FormData(event.currentTarget)
        void run(() => signIn(register ? '/auth/register' : '/auth/login',
          { name: data.get('name'), password: data.get('password') }))
      }}>
        <Field label="Имя пользователя"><input className="field" name="name" required minLength={3} autoComplete="username" /></Field>
        <Field label="Пароль"><input className="field" name="password" type="password" required minLength={10} autoComplete={register ? 'new-password' : 'current-password'} /></Field>
        {error && <div className="error" role="alert">{error}</div>}
        <button className="button primary" disabled={busy}>{register ? 'Создать аккаунт' : 'Войти'}</button>
      </form>
      <button className="text-button auth-switch" onClick={() => setRegister(!register)}>{register ? 'Уже есть аккаунт' : 'Создать аккаунт'}</button>
      {window.self !== window.top && <p><a className="text-button" href={window.location.href} target="_blank" rel="noreferrer">Открыть в отдельной вкладке <ArrowUpRight size={14} /></a></p>}
    </div></section>
  </main>
}

function Workspace({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [revision, setRevision] = useState(0)
  const refresh = () => setRevision(value => value + 1)
  const cabinets = useQuery<List<Cabinet>>('/cabinets', revision)
  const [choice, setChoice] = useState(() => {
    try { return localStorage.getItem('marketops-cabinet') ?? '' }
    catch { return '' }
  })
  const cabinet = cabinets.value?.items.find(item => item.id === choice) ?? cabinets.value?.items[0]
  const root = cabinet ? '/cabinets/' + cabinet.id : ''
  const [page, setPage] = useState<Page>(initialPage)
  const [days, setDays] = useState(14)
  const [category, setCategory] = useState('')
  const [mobile, setMobile] = useState(false)
  const [modal, setModal] = useState<Modal>(null)
  const [success, setSuccess] = useState('')
  const actions = useAction()
  const summary = useQuery<Pulse>(root && (page === 'overview' || page === 'pulse') ? root + '/reports/pulse' : null, revision)
  const readOnly = cabinet?.access_role === 'viewer'
  const showAdvertising = page === 'overview' && summary.value?.status === 'pending' && cabinet?.streams.includes('advertising')
  const adStatistics = useQuery<AdvertisingReport>(root && (page === 'campaigns' || showAdvertising)
    ? root + '/reports/advertising?days=' + days : null, revision)
  const rangeEnd = summary.value?.date
  let chartPath: string | null = null
  if (page === 'overview' && root && rangeEnd && !showAdvertising) {
    const rangeStart = new Date(rangeEnd + 'T12:00:00Z')
    rangeStart.setUTCDate(rangeStart.getUTCDate() - days + 1)
    chartPath = root + '/reports/pulse/series?' + new URLSearchParams({
      date_from: rangeStart.toISOString().slice(0, 10), date_to: rangeEnd, ...(category ? { category_id: category } : {}),
    })
  }
  const series = useQuery<List<Point>>(chartPath, revision)
  const campaigns = useQuery<List<Campaign>>(modal === 'rule' ? root + '/campaigns?status=active' : null, revision)

  useEffect(() => {
    const listener = () => setPage(initialPage())
    addEventListener('hashchange', listener)
    return () => removeEventListener('hashchange', listener)
  }, [])

  function navigate(target: Page) {
    setPage(target); setMobile(false); setSuccess(''); location.hash = target
  }

  function choose(id: string) {
    setChoice(id); setCategory('')
    try { localStorage.setItem('marketops-cabinet', id) }
    catch { /* Embedded browser sessions can block persistent preferences. */ }
  }

  function synced() {
    if (!root) return
    void actions.run(async () => {
      setSuccess('')
      const result = await api<{ cabinet: Cabinet; automation: { bid_actions: number } }>(root + '/sync-runs', 'POST', {})
      refresh()
      setSuccess(result.cabinet.status === 'error' ? `Ошибка синхронизации · ${result.cabinet.sync_error}`
        : result.automation.bid_actions ? `Синхронизация завершена · решений по ставкам: ${result.automation.bid_actions}` : 'Синхронизация завершена')
    })
  }

  return <div className="workspace">
    {mobile && <button className="mobile-backdrop" aria-label="Закрыть меню" onClick={() => setMobile(false)} />}
    <aside className={`sidebar ${mobile ? 'shown' : ''}`}>
      <Logo />
      <label className="cabinet-select">
        <span className={`market-icon ${cabinet?.marketplace === 'ozon' ? 'oz' : 'wb'}`}>{cabinet?.marketplace === 'ozon' ? 'O' : 'W'}</span>
        <span className="select-content"><span className="muted">{cabinet ? skipMarketNames[cabinet.marketplace] : 'Кабинет'}</span>
          <select aria-label="Выбор кабинета" value={cabinet?.id ?? ''} onChange={event => event.target.value === 'new' ? setModal('cabinet') : choose(event.target.value)}>
            {!cabinet && <option value="">Выберите кабинет</option>}
            {cabinets.value?.items.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            <option value="new">＋ Подключить кабинет</option>
          </select>
        </span>
        <ChevronDown size={15} className="cabinet-chevron" />
      </label>
      <nav aria-label="Разделы">
        {navigation.map(group => <div className="nav-group" key={group.label}>
          <p>{group.label}</p>{group.links.map(({ id, icon: Icon, label }) =>
            <button key={id} className={page === id ? 'nav-link active' : 'nav-link'} aria-current={page === id ? 'page' : undefined}
              onClick={() => navigate(id)}><Icon size={18} strokeWidth={1.85} /> {label}</button>)}
        </div>)}
      </nav>
      <div className="sidebar-foot"><a className="nav-link" href="/docs" target="_blank" rel="noreferrer"><CircleHelp size={18} /> Документация API</a></div>
    </aside>
    <div className="main-area">
      <header className="topbar">
        <div className="crumb"><button className="icon-button mobile-menu" aria-label="Меню" onClick={() => setMobile(true)}><Menu size={22} /></button>
          <span>Рабочее пространство</span><span className="divider">/</span><strong>{navigation.find(group => group.links.some(link => link.id === page))?.label}</strong></div>
        <div className="profile"><button className="icon-button" onClick={() => navigate('notifications')} aria-label="Уведомления"><Bell size={19} /></button>
          <div className="avatar" title={user.name}>{user.name.startsWith('demo-') ? 'D' : user.name[0].toUpperCase()}</div>
          <button className="icon-button" aria-label="Выйти" onClick={() => void actions.run(async () => { await api('/auth/logout', 'POST', {}); onLogout() })}><LogOut size={16} /></button>
        </div>
      </header>
      <main className={page === 'supply' ? 'content content-wide' : 'content'}>
        <div className="page-head">
          <div><div className="context">{cabinet?.demo && <span className="demo-label">Демо</span>}{cabinet && <span>{cabinet.name} <span className="mini-separator">·</span> {skipMarketNames[cabinet.marketplace]}</span>}</div>
            <h1>{title[page]}</h1>
            <p>{page === 'overview' ? (showAdvertising ? 'Рекламные показатели кабинета' : summary.value ? `Показатели за ${asDate(summary.value.date)}` : 'Показатели за последний завершённый день')
              : page === 'campaigns' ? 'Кампании, правила и управление ставками'
              : page === 'audit' ? 'Снимки изменений и сравнение показателей'
              : page === 'settings' ? 'Интеграции и источники данных' : null}</p>
          </div>
          <div className="toolbar main-actions">
            {page === 'overview' && cabinet && <>
              {!showAdvertising && <label className="select-button category-control"><SlidersHorizontal size={15} />
                <select aria-label="Категория графика" value={category} onChange={event => setCategory(event.target.value)}>
                  <option value="">Все категории</option>{summary.value?.categories.map(item => <option key={item.category_id}>{item.category_id}</option>)}
                </select><ChevronDown size={14} />
              </label>}
              <DatePicker days={days} setDays={setDays} />
            </>}
            {page === 'campaigns' && cabinet && <DatePicker days={days} setDays={setDays} />}
            {readOnly && <span className="muted">Только просмотр</span>}
            {cabinet && !readOnly && <button className="button sync-button" disabled={actions.busy} onClick={synced}>
              <RefreshCw size={16} className={actions.busy ? 'spin' : ''} /> <span>{actions.busy ? 'Обновление…' : 'Обновить'}</span>
            </button>}
            {page === 'settings' && <button className="button primary" onClick={() => setModal('cabinet')}><CirclePlus size={16} /> Кабинет</button>}
          </div>
        </div>
        {actions.error && <div className="error" role="alert">{actions.error}</div>}
        {success && <div className="success-banner" role="status">{success}<button className="icon-button" onClick={() => setSuccess('')} aria-label="Закрыть"><X size={15} /></button></div>}
        {!cabinet && <Data query={cabinets}>{() => <Panel title="Ваши кабинеты">
          <Empty><p>Подключите Wildberries или Ozon, чтобы начать работу</p><button className="button primary" onClick={() => setModal('cabinet')}><CirclePlus size={17} /> Подключить кабинет</button></Empty>
        </Panel>}</Data>}
        {cabinet && <CabinetReadOnly.Provider value={readOnly}><div key={cabinet.id} className="view">
          {page === 'overview' && (showAdvertising
            ? <><Data query={summary}>{report => <SummaryCards metrics={report.totals} issues={report.source_issues} />}</Data>
                <AdvertisingOverview query={adStatistics} navigate={navigate} /></>
            : <Overview pulse={summary} series={series} navigate={navigate} />)}
          {page === 'pulse' && <PulseView query={summary} />}
          {page === 'campaigns' && <Advertising root={root} cabinet={cabinet} revision={revision} refresh={refresh}
            statistics={adStatistics} onCreate={() => setModal('rule')} />}
          {page === 'inventory' && <Inventory root={root} revision={revision} refresh={refresh} fixedWindow={!cabinet.demo && cabinet.marketplace === 'wildberries'} />}
          {page === 'supply' && <SheetSummary root={root} revision={revision} refresh={refresh} />}
          {page === 'lost-goods' && <LostGoods root={root} cabinet={cabinet} revision={revision} />}
          {page === 'competitors' && <Competitors root={root} cabinetId={cabinet.id} revision={revision} refresh={refresh} />}
          {page === 'abc' && <Abc root={root} revision={revision} />}
          {page === 'pnl' && <Pnl root={root} timezone={cabinet.timezone} revision={revision} />}
          {page === 'finance' && <FinanceOperations root={root} cabinet={cabinet} revision={revision} refresh={refresh} />}
          {page === 'audit' && <Audit root={root} revision={revision} />}
          {page === 'notifications' && <Notifications root={root} revision={revision} navigate={navigate} />}
          {page === 'settings' && <Settings cabinet={cabinet} root={root} revision={revision} refresh={refresh} />}
        </div></CabinetReadOnly.Provider>}
      </main>
    </div>
    {modal === 'cabinet' && <Dialog title="Подключить кабинет" onClose={() => setModal(null)}><CabinetForm onCreated={item => { choose(item.id); setModal(null); refresh() }} /></Dialog>}
    {modal === 'rule' && <Dialog title="Новое правило" onClose={() => setModal(null)}><RuleForm root={root} campaigns={campaigns.value?.items ?? []} onSaved={() => { setModal(null); refresh() }} /></Dialog>}
  </div>
}

function App() {
  const [user, setUser] = useState<User | null>(null)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const [sessionLost, setSessionLost] = useState(false)
  useEffect(() => {
    const expire = () => { setUser(null); setSessionLost(true) }
    window.addEventListener('marketops:session-lost', expire)
    api<User>('/auth/me').then(setUser, error => { if (!(error instanceof ApiError && error.status === 401)) setError(error.message) }).finally(() => setReady(true))
    return () => window.removeEventListener('marketops:session-lost', expire)
  }, [])
  if (!ready) return <div className="splash"><Logo /><p>Загрузка…</p></div>
  if (error) return <div className="splash"><Logo /><p className="error">{error}</p><button className="button" onClick={() => location.reload()}>Повторить</button></div>
  return user ? <Workspace user={user} onLogout={() => setUser(null)} /> :
    <Auth sessionLost={sessionLost} onAuth={user => { setSessionLost(false); setUser(user) }} />
}

createRoot(document.getElementById('root')!).render(<App />)

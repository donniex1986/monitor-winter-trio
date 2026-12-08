// CF-Server-Monitor 的 API 客户端：站点配置、鉴权、节点与历史数据、
// 实时 WebSocket、Turnstile 人机验证。主题内部的 Node / History 形状
// 保持不变（见 src/lib/api.ts），这里只做 CFSM 原始字段到内部形状的映射。
//
// 字段依据（2026-12-08 在老板面板 https://mb.12191315.xyz 实测）：
//   GET /api/config   -> { version, is_public, authorization, turnstile_*,
//                          custom_ct/cu/cm/bd_name, node_1..4_name, site_title,
//                          frontend_ws_timeout_minutes, long_history_points,
//                          latency_window: { points: 20, hours: 2 }, theme_options }
//   GET /api/servers  -> { servers: [...], stats, regionStats,
//                          sysConfig: { show_price, show_expire, show_tf,
//                          show_three_net_details, ... } }
//   服务器对象：id 是 UUID 字符串；price 是字符串；currency 是符号（¥/$/€…）；
//   ram_total/ram_used、disk_total/disk_used 以 MB 计；net_rx/net_tx 以字节计；
//   load_avg 是 "0.10 0.20 0.30" 字符串；boot_time 是毫秒时间戳字符串；
//   ping_ct/cu/cm/bd、loss_ct/cu/cm/bd 是数字、false（未配置）或 0（无数据）；
//   三网详情开启时 servers[].ping / servers[].loss 是最近 2 小时、最多 20 点的窗口。
//   GET /api/history/all?id=&hours= -> 行数组 { timestamp(毫秒), cpu, ram_used,
//                          disk_used, net_in_speed, net_out_speed, swap_used,
//                          tcp_conn, udp_conn, processes, ping_ct..., loss_ct... }
//                          小时只允许 0.167/0.5/1/6/12/24/48/96/168，>24 小时要登录。
//   WebSocket /api/ws?subscribe=all，建连后发 { type:"subscribe", scope:"all", ids }，
//                          收到 { type:"batchUpdate", updates:[{ serverId,
//                          samples:[{ ts, data }] }] }。

import type { Metrics, Node } from "./api.ts"

/** /api/config 的回答。 */
export type SiteConfig = {
  version: string
  is_public: boolean
  authorization: boolean
  turnstile_enabled: boolean | string
  turnstile_login_enabled: boolean | string
  turnstile_site_key: string
  custom_ct_name: string
  custom_cu_name: string
  custom_cm_name: string
  custom_bd_name: string
  node_1_name: string
  node_2_name: string
  node_3_name: string
  node_4_name: string
  site_title: string
  display_mode: string
  preferred_theme: string
  default_language: string
  frontend_ws_timeout_minutes: number
  long_history_points: number
  latency_window: { points: number; hours: number }
  theme_options: Record<string, unknown>
  verified: boolean
  turnstile_verified: string | null
}

/** /api/servers 里一个服务器的原始对象（只列主题用到的字段）。 */
export type CfsmServer = {
  id: string
  name: string
  server_group?: string
  region?: string
  price?: string
  billing_cycle?: string
  currency?: string
  expire_date?: string
  traffic_limit?: string | number
  traffic_calc_type?: string
  reset_day?: number
  is_hidden?: string
  sort_order?: number
  is_online?: boolean
  node_1?: string
  node_2?: string
  node_3?: string
  node_4?: string
  cpu?: number
  load_avg?: string
  ram_total?: number
  ram_used?: number
  swap_total?: number
  swap_used?: number
  disk_total?: number
  disk_used?: number
  net_in_speed?: number
  net_out_speed?: number
  net_rx?: number
  net_tx?: number
  net_rx_monthly?: number
  net_tx_monthly?: number
  tcp_conn?: number
  udp_conn?: number
  processes?: number
  cpu_cores?: number
  cpu_info?: string
  arch?: string
  os?: string
  kernel_version?: string
  agent_version?: string
  boot_time?: string | number
  last_updated?: number
  ping_ct?: number | boolean
  ping_cu?: number | boolean
  ping_cm?: number | boolean
  ping_bd?: number | boolean
  loss_ct?: number | boolean
  loss_cu?: number | boolean
  loss_cm?: number | boolean
  loss_bd?: number | boolean
  ping_node_1?: number | boolean
  ping_node_2?: number | boolean
  ping_node_3?: number | boolean
  ping_node_4?: number | boolean
  loss_node_1?: number | boolean
  loss_node_2?: number | boolean
  loss_node_3?: number | boolean
  loss_node_4?: number | boolean
  ping?: { ts: number; ct?: number | boolean; cu?: number | boolean; cm?: number | boolean; bd?: number | boolean; node_1?: number | boolean; node_2?: number | boolean; node_3?: number | boolean; node_4?: number | boolean }[]
  loss?: { ts: number; ct?: number | boolean; cu?: number | boolean; cm?: number | boolean; bd?: number | boolean; node_1?: number | boolean; node_2?: number | boolean; node_3?: number | boolean; node_4?: number | boolean }[]
}

/** /api/history/all 的一行。 */
export type CfsmHistoryRow = {
  timestamp: number
  cpu?: number
  ram_used?: number
  disk_used?: number
  net_in_speed?: number
  net_out_speed?: number
  swap_used?: number
  tcp_conn?: number
  udp_conn?: number
  processes?: number
  ping_ct?: number | boolean | null
  ping_cu?: number | boolean | null
  ping_cm?: number | boolean | null
  ping_bd?: number | boolean | null
  ping_node_1?: number | boolean | null
  ping_node_2?: number | boolean | null
  ping_node_3?: number | boolean | null
  ping_node_4?: number | boolean | null
  loss_ct?: number | boolean | null
  loss_cu?: number | boolean | null
  loss_cm?: number | boolean | null
  loss_bd?: number | boolean | null
  loss_node_1?: number | boolean | null
  loss_node_2?: number | boolean | null
  loss_node_3?: number | boolean | null
  loss_node_4?: number | boolean | null
}

export class CfsmError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const JWT_KEY = "jwt_token"
const TURNSTILE_TOKEN_KEY = "turnstile_token"
const TURNSTILE_VERIFIED_KEY = "turnstile_verified"

/** 管理员在 /admin 登录后，JWT 存在这里；主题读它发 Bearer。 */
export function getJwt(): string | null {
  try {
    return localStorage.getItem(JWT_KEY)
  } catch {
    return null
  }
}

export function isAdminLoggedIn(): boolean {
  return !!getJwt()
}

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Storage 关了也照常跑，只是这次选择不持久。
  }
}

function removeStored(key: string) {
  try {
    localStorage.removeItem(key)
  } catch {
    // Ignore.
  }
}

const turnstileEnabled = (v: boolean | string | undefined) => v === true || v === "true"

/**
 * 带 CFSM 鉴权的请求：JWT（管理员已登录时）、Turnstile token / 已验证戳。
 * 401 清掉 JWT（登录已失效）；403 清掉 Turnstile 凭证（验证已过期）。
 * 任何回答里带的 turnstile_verified 都会存下来，供后续请求复用。
 */
export async function cfsmFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = { "Content-Type": "application/json" }
  const jwt = getJwt()
  if (jwt) headers.Authorization = `Bearer ${jwt}`
  const turnstileToken = stored(TURNSTILE_TOKEN_KEY)
  if (turnstileToken) headers["X-Turnstile-Token"] = turnstileToken
  const verified = stored(TURNSTILE_VERIFIED_KEY)
  if (verified) headers["X-Turnstile-Verified"] = verified

  const res = await fetch(path, { ...init, headers: { ...headers, ...(init.headers as Record<string, string> | undefined) }, credentials: "include" })
  if (res.status === 401) {
    removeStored(JWT_KEY)
    throw new CfsmError(401, "需要登录后查看")
  }
  if (res.status === 403) {
    removeStored(TURNSTILE_TOKEN_KEY)
    removeStored(TURNSTILE_VERIFIED_KEY)
    throw new CfsmError(403, "人机验证已过期，请刷新页面重试")
  }
  if (!res.ok) {
    const text = res.headers.get("content-type")?.startsWith("text/plain") ? (await res.text()).trim() : ""
    throw new CfsmError(res.status, text || (res.status >= 500 ? `服务暂时无法访问（HTTP ${res.status}），稍后再试` : `请求被拦截（HTTP ${res.status}），稍后再试`))
  }
  const data = (await res.json()) as Record<string, unknown> & T
  if (data && typeof data === "object" && typeof data.turnstile_verified === "string" && data.turnstile_verified) {
    store(TURNSTILE_VERIFIED_KEY, data.turnstile_verified)
    removeStored(TURNSTILE_TOKEN_KEY)
  }
  return data as T
}

export function fetchSiteConfig(): Promise<SiteConfig> {
  return cfsmFetch<SiteConfig>("/api/config")
}

export type ServersResponse = {
  servers: CfsmServer[]
  stats?: { total: number; online: number; offline: number }
  regionStats?: Record<string, number>
  sysConfig?: {
    show_price?: boolean
    show_expire?: boolean
    show_tf?: boolean
    show_three_net_details?: boolean
    custom_ct_name?: string
    custom_cu_name?: string
    custom_cm_name?: string
    custom_bd_name?: string
    node_1_name?: string
    node_2_name?: string
    node_3_name?: string
    node_4_name?: string
    latency_window?: { points: number; hours: number }
  }
}

export function fetchServers(): Promise<ServersResponse> {
  return cfsmFetch<ServersResponse>("/api/servers")
}

export function fetchServerDetail(id: string): Promise<CfsmServer> {
  return cfsmFetch<CfsmServer>(`/api/server?id=${encodeURIComponent(id)}`)
}

/** 历史只允许这些小时数；超过 24 小时匿名访问会 401。 */
export const HISTORY_HOURS = [0.167, 0.5, 1, 6, 12, 24, 48, 96, 168] as const

export function fetchHistoryAll(id: string, hours: number): Promise<CfsmHistoryRow[]> {
  const allowed = HISTORY_HOURS.includes(hours as (typeof HISTORY_HOURS)[number]) ? hours : 6
  return cfsmFetch<CfsmHistoryRow[]>(`/api/history/all?id=${encodeURIComponent(id)}&hours=${allowed}`)
}

/**
 * 保存主题配置：读回当前全站 theme_options，把本主题的键合进去再整体
 * POST，避免把别的主题（或面板自带主题）存的键清掉。
 */
export async function saveThemeOptions(patch: Record<string, unknown>): Promise<void> {
  const current = await fetchSiteConfig()
  const merged = { ...(current.theme_options ?? {}), ...patch }
  await cfsmFetch("/api/theme_options", { method: "POST", body: JSON.stringify(merged) })
}

// ---- 字段映射 ----

/** 在线阈值与面板内置前端一致：5 分钟内没上报算离线。 */
export const ONLINE_THRESHOLD_MS = 300_000

const MiB = 1024 * 1024
const num = (v: unknown, fallback = 0) => (typeof v === "number" && Number.isFinite(v) ? v : fallback)
/** CFSM 的内存/硬盘以 MB 计，主题内部以字节计。 */
const mbToBytes = (v: unknown) => num(v) * MiB

/** "0.10 0.20 0.30"（也容忍换行分隔）-> [0.10, 0.20, 0.30]。 */
export function parseLoadAvg(value: unknown): [number, number, number] {
  if (typeof value !== "string") return [0, 0, 0]
  const parts = value.split(/\s+/).map((s) => Number(s)).filter((n) => Number.isFinite(n))
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0]
}

/**
 * 延迟值：>0 的数字是毫秒；false / "false" 是探测未配置；0 是无数据；
 * null 是超时（历史行里）。返回 null 表示"无可用数值"，调用方按场景
 * 决定是记一次超时还是直接跳过这一行。
 */
export function pingMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value
  return null
}

/** 探测是否配置了：数字（包括 0）或 null 都算配置过，只有 false / "false" / 缺失不算。 */
export function pingConfigured(value: unknown): boolean {
  return value !== false && value !== "false" && value !== undefined
}

/** 流量上限：面板里存的是 GB 数字（"1TB" 只是文档示例）；带单位的字符串也认。 */
export function parseTrafficLimit(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value * 1024 ** 3
  if (typeof value === "string") {
    const m = value.trim().match(/^([\d.]+)\s*([kmgtp]?i?b)?$/i)
    if (m) {
      const n = Number(m[1])
      if (Number.isFinite(n) && n > 0) {
        const unit = (m[2] || "GB").toUpperCase().replace("IB", "B")
        const pow = { B: 0, KB: 1, MB: 2, GB: 3, TB: 4, PB: 5 }[unit] ?? 3
        return n * 1024 ** pow
      }
    }
  }
  return 0
}

/** 面板存的是货币符号（¥/$/€/HK$…），主题内部要 ISO 代码。未知符号原样保留。 */
const CURRENCY_SYMBOLS: Record<string, string> = {
  "$": "USD", "¥": "CNY", "€": "EUR", "£": "GBP", "¥JPY": "JPY", "HK$": "HKD",
  "A$": "AUD", "C$": "CAD", "S$": "SGD", "NZ$": "NZD", "₣": "CHF", "₩": "KRW",
  "₹": "INR", "฿": "THB", "₫": "VND", "₱": "PHP", "Rp": "IDR", "RM": "MYR",
  "₺": "TRY", "₪": "ILS", "৳": "BDT", "₨": "PKR", "LKR": "LKR", "₮": "MNT",
  "₽": "RUB", "R$": "BRL", "kr": "SEK", "zł": "PLN", "₴": "UAH", "₸": "KZT",
}
export function currencyCode(symbol: unknown): string {
  if (typeof symbol !== "string" || !symbol) return "USD"
  return CURRENCY_SYMBOLS[symbol.trim()] ?? symbol.trim().toUpperCase()
}

const BILLING_CYCLES: Record<string, string> = {
  month: "monthly", quarter: "quarterly", half_year: "semiannual", year: "yearly",
  two_years: "biennial", three_years: "triennial", four_years: "48m", five_years: "60m", once: "once",
}
export function mapBillingCycle(cycle: unknown): string {
  if (typeof cycle !== "string" || !cycle) return "monthly"
  if (cycle in BILLING_CYCLES) return BILLING_CYCLES[cycle]
  return /^\d+m$/.test(cycle) ? cycle : "monthly"
}

const TRAFFIC_MODES: Record<string, string> = { total: "sum", ul: "up", dl: "down", max: "max" }
export function mapTrafficMode(mode: unknown): string {
  return typeof mode === "string" && mode in TRAFFIC_MODES ? TRAFFIC_MODES[mode] : "sum"
}

/** 探测点名字：站点配置里的自定义名，缺了就用默认。 */
export type ProbeNames = {
  ct: string; cu: string; cm: string; bd: string
  node1: string; node2: string; node3: string; node4: string
}

export function probeNamesFromConfig(config: Partial<SiteConfig> & { sysConfig?: ServersResponse["sysConfig"] }): ProbeNames {
  const sys = config.sysConfig ?? {}
  return {
    ct: sys.custom_ct_name || (config as SiteConfig).custom_ct_name || "电信",
    cu: sys.custom_cu_name || (config as SiteConfig).custom_cu_name || "联通",
    cm: sys.custom_cm_name || (config as SiteConfig).custom_cm_name || "移动",
    bd: sys.custom_bd_name || (config as SiteConfig).custom_bd_name || "BGP",
    node1: sys.node_1_name || (config as SiteConfig).node_1_name || "节点 1",
    node2: sys.node_2_name || (config as SiteConfig).node_2_name || "节点 2",
    node3: sys.node_3_name || (config as SiteConfig).node_3_name || "节点 3",
    node4: sys.node_4_name || (config as SiteConfig).node_4_name || "节点 4",
  }
}

/** 探测任务 id：1 电信、2 联通、3 移动、4 BGP、5-8 自定义节点 1-4。 */
export const PROBE_IDS = { ct: 1, cu: 2, cm: 3, bd: 4, node1: 5, node2: 6, node3: 7, node4: 8 } as const
const PROBE_KEYS = ["ct", "cu", "cm", "bd", "node_1", "node_2", "node_3", "node_4"] as const
const PROBE_ID_BY_KEY: Record<string, number> = { ct: 1, cu: 2, cm: 3, bd: 4, node_1: 5, node_2: 6, node_3: 7, node_4: 8 }
const PROBE_NAME_BY_KEY: Record<string, keyof ProbeNames> = {
  ct: "ct", cu: "cu", cm: "cm", bd: "bd", node_1: "node1", node_2: "node2", node_3: "node3", node_4: "node4",
}

function daysUntil(date: string | null): number | null {
  if (!date) return null
  const target = new Date(`${date}T00:00:00`).getTime()
  if (Number.isNaN(target)) return null
  return Math.ceil((target - Date.now()) / 86400000)
}

/** 上报样本里的实时指标（/api/servers 合并的字段和 WS 推送的 data 同形）。 */
type MetricsSource = Pick<CfsmServer, "cpu" | "load_avg" | "ram_total" | "ram_used" | "swap_total" | "swap_used" | "disk_total" | "disk_used" | "net_in_speed" | "net_out_speed" | "net_rx" | "net_tx" | "net_rx_monthly" | "net_tx_monthly" | "tcp_conn" | "udp_conn" | "processes" | "boot_time">

function mapMetrics(src: MetricsSource, now: number): Metrics | null {
  const cpu = num(src.cpu)
  const load = parseLoadAvg(src.load_avg)
  const boot = typeof src.boot_time === "string" ? Number(src.boot_time) : num(src.boot_time)
  return {
    uptime: boot > 0 ? Math.max(0, (now - boot) / 1000) : 0,
    cpu,
    load,
    mem_total: mbToBytes(src.ram_total),
    mem_used: mbToBytes(src.ram_used),
    swap_total: mbToBytes(src.swap_total),
    swap_used: mbToBytes(src.swap_used),
    disk_total: mbToBytes(src.disk_total),
    disk_used: mbToBytes(src.disk_used),
    net_rx: num(src.net_in_speed),
    net_tx: num(src.net_out_speed),
    total_rx: num(src.net_rx),
    total_tx: num(src.net_tx),
    month_rx: num(src.net_rx_monthly),
    month_tx: num(src.net_tx_monthly),
    tcp: num(src.tcp_conn),
    udp: num(src.udp_conn),
    procs: num(src.processes),
  }
}

/**
 * /api/servers 的服务器对象 -> 主题内部 Node。
 * 没有对应来源的字段：day_rx/day_tx（面板不提供当日流量）、hostname/ip
 * （面板只给 ip_v4/ip_v6 可达标志，不是地址）、remark（管理端内部备注，
 * 面板接口不返回）、public_remark（无对应字段）、virt（探针不上报）。
 */
export function mapServerToNode(raw: CfsmServer): Node {
  const now = Date.now()
  const lastUpdated = num(raw.last_updated)
  const online = typeof raw.is_online === "boolean" ? raw.is_online : lastUpdated > 0 && now - lastUpdated < ONLINE_THRESHOLD_MS
  const metrics = lastUpdated > 0 ? mapMetrics(raw, now) : null
  const price = typeof raw.price === "string" ? parseFloat(raw.price) : num(raw.price)
  const trafficLimit = parseTrafficLimit(raw.traffic_limit)
  const trafficMode = mapTrafficMode(raw.traffic_calc_type)
  const monthRx = num(raw.net_rx_monthly)
  const monthTx = num(raw.net_tx_monthly)
  const monthUsed = trafficMode === "up" ? monthRx : trafficMode === "down" ? monthTx : trafficMode === "max" ? Math.max(monthRx, monthTx) : monthRx + monthTx
  const expiresAt = raw.expire_date || null
  const resetDay = num(raw.reset_day, 1) || 1
  const today = new Date()
  const monthStart = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(Math.min(resetDay, 28)).padStart(2, "0")}`
  return {
    id: raw.id,
    name: raw.name ?? "",
    sort: num(raw.sort_order),
    public: raw.is_hidden !== "1",
    online,
    country: (raw.region ?? "").toUpperCase(),
    group: raw.server_group ?? "",
    public_remark: "",
    last_seen: lastUpdated > 0 ? Math.floor(lastUpdated / 1000) : 0,
    last_seen_ago: lastUpdated > 0 ? Math.floor((now - lastUpdated) / 1000) : null,
    metrics,
    os: raw.os ?? "",
    kernel: raw.kernel_version ?? "",
    arch: raw.arch ?? "",
    virt: "none",
    cpu_name: raw.cpu_info ?? "",
    cpu_cores: num(raw.cpu_cores),
    mem_total: mbToBytes(raw.ram_total),
    swap_total: mbToBytes(raw.swap_total),
    disk_total: mbToBytes(raw.disk_total),
    agent_version: raw.agent_version ?? "",
    price: Number.isFinite(price) ? price : 0,
    currency: currencyCode(raw.currency),
    billing_cycle: mapBillingCycle(raw.billing_cycle),
    expires_at: expiresAt,
    expires_in: daysUntil(expiresAt),
    traffic_limit: trafficLimit,
    traffic_mode: trafficMode,
    traffic_reset_day: resetDay,
    traffic_base: 1024,
    total_rx: num(raw.net_rx),
    total_tx: num(raw.net_tx),
    month_rx: monthRx,
    month_tx: monthTx,
    month_used: monthUsed,
    month_start: monthStart,
    // 面板不提供当日流量：留空，界面显示"—"。
    day_rx: undefined,
    day_tx: undefined,
  }
}

/** WS 推送的样本（data）合并进已有节点：只刷新指标与在线状态。 */
export function applySampleToNode(prev: Node, data: MetricsSource & { last_updated?: number; ping_ct?: unknown; ping_cu?: unknown; ping_cm?: unknown; ping_bd?: unknown }): Node {
  const now = Date.now()
  const lastUpdated = num(data.last_updated, now)
  const online = now - lastUpdated < ONLINE_THRESHOLD_MS
  const metrics = mapMetrics(data, now)
  return {
    ...prev,
    online,
    last_seen: Math.floor(lastUpdated / 1000),
    last_seen_ago: Math.floor((now - lastUpdated) / 1000),
    metrics,
    total_rx: num(data.net_rx, prev.total_rx),
    total_tx: num(data.net_tx, prev.total_tx),
    month_rx: num(data.net_rx_monthly, prev.month_rx),
    month_tx: num(data.net_tx_monthly, prev.month_tx),
    month_used: undefined,
  }
}

// ---- 历史 ----

export type CfsmHistory = {
  metrics: {
    ts: number
    cpu: number
    mem_used: number
    disk_used: number
    net_rx: number
    net_tx: number
    swap_used?: number
    tcp?: number
    udp?: number
    procs?: number
  }[]
  ping: { task_id: number; ts: number; latency: number | null; loss?: number }[]
  probes: Record<string, string>
  loss?: Record<string, number>
}

/**
 * /api/history/all 的行 -> 主题内部历史。
 * 延迟：false/"false" 是探测未配置（不产生点）；0 是无数据（不产生点）；
 * null 是超时（产生 latency null 的点）；>0 是毫秒。
 * 窗口丢包率是各行 loss 的均值（近似值，见 PORTING.md）。
 * CFSM 不给 cpu_max / net_rx_max / minutes / step，主题里对应功能为空。
 */
export function mapHistoryRows(rows: CfsmHistoryRow[], server: CfsmServer, names: ProbeNames): CfsmHistory {
  const metrics = rows.map((r) => ({
    ts: Math.floor(num(r.timestamp) / 1000),
    cpu: num(r.cpu),
    mem_used: mbToBytes(r.ram_used),
    disk_used: mbToBytes(r.disk_used),
    net_rx: num(r.net_in_speed),
    net_tx: num(r.net_out_speed),
    swap_used: mbToBytes(r.swap_used),
    tcp: num(r.tcp_conn),
    udp: num(r.udp_conn),
    procs: num(r.processes),
  }))
  const probes: Record<string, string> = {}
  const ping: CfsmHistory["ping"] = []
  const lossSums = new Map<number, { sum: number; count: number }>()
  for (const key of PROBE_KEYS) {
    const id = PROBE_ID_BY_KEY[key]
    const pingKey = `ping_${key}` as keyof CfsmHistoryRow
    const lossKey = `loss_${key}` as keyof CfsmHistoryRow
    // 自定义节点只在服务器配了目标时才算探测。
    if (key.startsWith("node_") && !server[key as "node_1" | "node_2" | "node_3" | "node_4"]) continue
    let any = false
    for (const r of rows) {
      const v = r[pingKey]
      if (!pingConfigured(v)) continue
      any = true
      const latency = v === null ? null : pingMs(v)
      if (v === 0) continue
      ping.push({ task_id: id, ts: Math.floor(num(r.timestamp) / 1000), latency })
      const loss = r[lossKey]
      if (typeof loss === "number" && Number.isFinite(loss)) {
        const acc = lossSums.get(id) ?? { sum: 0, count: 0 }
        acc.sum += loss
        acc.count++
        lossSums.set(id, acc)
      }
    }
    if (any) probes[id] = names[PROBE_NAME_BY_KEY[key]]
  }
  const loss: Record<string, number> = {}
  for (const [id, acc] of lossSums) {
    const mean = acc.count ? acc.sum / acc.count : 0
    if (mean > 0) loss[id] = mean
  }
  return { metrics, ping, probes, loss: Object.keys(loss).length ? loss : undefined }
}

// ---- 实时 WebSocket ----

export type BatchUpdate = {
  serverId: string
  ts: number
  data: Record<string, unknown> & MetricsSource & { last_updated?: number }
}

export type WsCallbacks = {
  onBatch: (updates: BatchUpdate[]) => void
  onStatus?: (connected: boolean, note?: string) => void
}

/**
 * CFSM 的 /api/ws：同源走 cfsm_auth Cookie，跨域才在 URL 上带 token=<jwt>。
 * 建连后发 { type:"subscribe", scope:"all", ids }；收到 batchUpdate 后回调。
 * 断线指数退避重连（1s 起，最多 10 次，与面板内置前端一致）；页面不可见
 * 时断开、可见时重连；frontend_ws_timeout_minutes > 0 时到时主动断开重连。
 */
export function connectCfsmWs(opts: {
  scope: "all" | string
  ids: string[]
  timeoutMinutes: number
  onBatch: (updates: BatchUpdate[]) => void
  onStatus?: (connected: boolean, note?: string) => void
}): { close: () => void } {
  let socket: WebSocket | null = null
  let closed = false
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let lifetimeTimer: ReturnType<typeof setTimeout> | null = null
  let reconnectAttempts = 0
  let reconnectDelay = 1000
  let silentTimer: ReturnType<typeof setTimeout> | null = null

  const clearTimers = () => {
    if (reconnectTimer) clearTimeout(reconnectTimer)
    if (lifetimeTimer) clearTimeout(lifetimeTimer)
    if (silentTimer) clearTimeout(silentTimer)
    reconnectTimer = lifetimeTimer = silentTimer = null
  }

  const connect = () => {
    if (closed) return
    let url: URL
    try {
      url = new URL(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/ws`)
    } catch {
      opts.onStatus?.(false, "WebSocket 不可用")
      return
    }
    url.searchParams.set("subscribe", opts.scope)
    const jwt = getJwt()
    // 同源靠 Cookie；只有跨域才把 token 放 URL 上。
    if (jwt) url.searchParams.set("token", jwt)
    let ws: WebSocket
    try {
      ws = new WebSocket(url.toString())
    } catch {
      scheduleReconnect()
      return
    }
    socket = ws

    const watch = () => {
      if (silentTimer) clearTimeout(silentTimer)
      silentTimer = setTimeout(() => {
        opts.onStatus?.(false, "实时数据中断，正在重新连接")
        reconnect()
      }, 10_000)
    }
    watch()

    ws.addEventListener("open", () => {
      if (ws !== socket || closed) return
      reconnectDelay = 1000
      reconnectAttempts = 0
      try {
        ws.send(JSON.stringify({ type: "subscribe", scope: opts.scope, ids: opts.ids }))
      } catch {
        // 发送失败走 close/reconnect。
      }
      opts.onStatus?.(true, "connected")
      if (opts.timeoutMinutes > 0) {
        if (lifetimeTimer) clearTimeout(lifetimeTimer)
        lifetimeTimer = setTimeout(() => {
          if (ws !== socket || closed) return
          try {
            ws.close(1000, "connection lifetime exceeded")
          } catch {
            // Ignore.
          }
        }, opts.timeoutMinutes * 60_000)
      }
    })
    ws.addEventListener("message", (event) => {
      if (ws !== socket || closed) return
      let msg: { type?: string; updates?: { serverId: string; samples?: { ts?: number; timestamp?: number; data?: Record<string, unknown>; payload?: Record<string, unknown>; metrics?: Record<string, unknown> }[] }[]; ts?: number } | null = null
      try {
        msg = typeof event.data === "string" ? JSON.parse(event.data) : null
      } catch {
        return
      }
      if (!msg) return
      watch()
      if (msg.type !== "batchUpdate" || !Array.isArray(msg.updates)) return
      const updates: BatchUpdate[] = []
      for (const update of msg.updates) {
        if (!update || !update.serverId || !Array.isArray(update.samples)) continue
        for (const sample of update.samples) {
          const data = sample?.data ?? sample?.payload ?? sample?.metrics
          if (!data || typeof data !== "object") continue
          updates.push({
            serverId: update.serverId,
            ts: typeof sample.ts === "number" ? sample.ts : typeof sample.timestamp === "number" ? sample.timestamp : typeof msg.ts === "number" ? msg.ts : Date.now() / 1000,
            data: data as BatchUpdate["data"],
          })
        }
      }
      if (updates.length) opts.onBatch(updates)
    })
    ws.addEventListener("error", () => {
      try {
        ws.close()
      } catch {
        // Ignore.
      }
    })
    ws.addEventListener("close", () => {
      if (ws !== socket || closed) return
      socket = null
      opts.onStatus?.(false, "disconnected")
      scheduleReconnect()
    })
  }

  const scheduleReconnect = () => {
    if (closed || reconnectTimer) return
    if (reconnectAttempts >= 10) {
      opts.onStatus?.(false, "重连次数已达上限")
      return
    }
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      reconnectAttempts++
      const delay = reconnectDelay
      reconnectDelay = Math.min(reconnectDelay * 2, 30_000)
      setTimeout(connect, delay)
    }, 50)
  }

  const reconnect = () => {
    if (socket) {
      socket.onclose = null
      try {
        socket.close()
      } catch {
        // Ignore.
      }
      socket = null
    }
    if (silentTimer) clearTimeout(silentTimer)
    scheduleReconnect()
  }

  const onVisibility = () => {
    if (document.hidden) {
      if (socket) {
        socket.onclose = null
        try {
          socket.close()
        } catch {
          // Ignore.
        }
        socket = null
      }
      if (reconnectTimer) clearTimeout(reconnectTimer)
      reconnectTimer = null
      if (silentTimer) clearTimeout(silentTimer)
      silentTimer = null
    } else {
      reconnectAttempts = 0
      reconnectDelay = 1000
      connect()
    }
  }
  document.addEventListener("visibilitychange", onVisibility)
  connect()

  return {
    close() {
      closed = true
      document.removeEventListener("visibilitychange", onVisibility)
      clearTimers()
      if (socket) {
        socket.onclose = null
        try {
          socket.close()
        } catch {
          // Ignore.
        }
        socket = null
      }
    },
  }
}

// ---- Turnstile ----

const TURNSTILE_SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js"
let turnstileScriptPromise: Promise<void> | null = null

export function loadTurnstileScript(): Promise<void> {
  if (typeof window !== "undefined" && (window as unknown as { turnstile?: unknown }).turnstile) return Promise.resolve()
  if (turnstileScriptPromise) return turnstileScriptPromise
  turnstileScriptPromise = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script")
    script.src = TURNSTILE_SCRIPT_SRC
    script.async = true
    script.onload = () => resolve()
    script.onerror = () => {
      turnstileScriptPromise = null
      reject(new Error("Turnstile 脚本加载失败"))
    }
    document.head.appendChild(script)
  })
  return turnstileScriptPromise
}

/**
 * 在容器里渲染一次 Turnstile，拿到 token 后存下来，再用它请求 /api/config
 * 换取 turnstile_verified（cfsmFetch 会自动存）。返回是否通过验证。
 */
export async function verifyTurnstile(container: HTMLElement, siteKey: string): Promise<boolean> {
  await loadTurnstileScript()
  const turnstile = (window as unknown as { turnstile: { render: (el: HTMLElement, opts: Record<string, unknown>) => unknown } }).turnstile
  return new Promise<boolean>((resolve) => {
    turnstile.render(container, {
      sitekey: siteKey,
      callback: async (token: string) => {
        if (token) store(TURNSTILE_TOKEN_KEY, token)
        try {
          const config = await fetchSiteConfig()
          resolve(config.verified === true || !!stored(TURNSTILE_VERIFIED_KEY))
        } catch {
          resolve(false)
        }
      },
      errorCallback: () => resolve(false),
      expiredCallback: () => {
        removeStored(TURNSTILE_TOKEN_KEY)
        resolve(false)
      },
    })
  })
}

export function turnstileIsEnabled(config: SiteConfig | null | undefined): boolean {
  return !!config && turnstileEnabled(config.turnstile_enabled)
}

/** 站点是否需要访客先过 Turnstile 才能读数据。 */
export function needsTurnstile(config: SiteConfig | null | undefined): boolean {
  if (!config) return false
  return turnstileIsEnabled(config) && config.verified !== true && !stored(TURNSTILE_VERIFIED_KEY)
}

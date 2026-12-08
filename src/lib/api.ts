import { useEffect, useState } from "react"

import { readNodesSnapshot, recordNodesSnapshot } from "./admin.ts"
import {
  applySampleToNode,
  CfsmError,
  fetchHistoryAll,
  fetchServers,
  fetchServerDetail,
  fetchSiteConfig,
  isAdminLoggedIn,
  mapHistoryRows,
  mapServerToNode,
  needsTurnstile as siteNeedsTurnstile,
  probeNamesFromConfig,
  connectCfsmWs,
  type CfsmHistory,
  type CfsmServer,
  type ProbeNames,
  type SiteConfig,
} from "./cfsm.ts"
import { appendPingSample, seedPingFromServers } from "./pingStore.ts"
import { whenStill } from "./still.ts"

export type Metrics = {
  uptime: number
  cpu: number
  load: [number, number, number]
  mem_total: number
  mem_used: number
  swap_total: number
  swap_used: number
  disk_total: number
  disk_used: number
  net_rx: number
  net_tx: number
  total_rx: number
  total_tx: number
  month_rx: number
  month_tx: number
  tcp: number
  udp: number
  procs: number
}

export type Node = {
  /** CFSM 的服务器 id 是 UUID 字符串。 */
  id: string
  name: string
  sort: number
  public: boolean
  online: boolean
  /** ISO 3166-1 alpha-2, or empty when the panel could not locate the address. */
  country: string
  /** Set by the operator; empty is ungrouped. */
  group?: string
  /** CFSM 没有对应字段，恒为空。 */
  public_remark?: string
  last_seen: number
  /** Seconds since `last_seen`, null for a node never seen. */
  last_seen_ago?: number | null
  metrics: Metrics | null
  os: string
  kernel: string
  arch: string
  virt: string
  cpu_name: string
  cpu_cores: number
  mem_total: number
  swap_total: number
  disk_total: number
  agent_version: string
  price: number
  currency: string
  billing_cycle: string
  expires_at: string | null
  /**
   * Days until `expires_at` on the panel's calendar, negative once past, null
   * without a date.
   */
  expires_in?: number | null
  traffic_limit: number
  traffic_mode: string
  traffic_reset_day: number
  /** Byte base the plan meters traffic in: 1024 (binary) on CFSM. */
  traffic_base?: number
  total_rx: number
  total_tx: number
  month_rx: number
  month_tx: number
  /** This period's usage as the plan meters it (`traffic_mode`). */
  month_used?: number
  month_start: string
  /** CFSM 不提供当日流量：缺失，界面显示"—"。 */
  day_rx?: number
  day_tx?: number
  /** Panel only. CFSM 的面板接口不返回这些。 */
  hostname?: string
  ip?: string
  remark?: string
}

/** Every group in use, in the order of the first node carrying it: the operator's node order decides the tab order. */
export function groupsOf(nodes: Pick<Node, "group">[]): string[] {
  return [...new Set(nodes.map((n) => n.group ?? "").filter(Boolean))]
}

export { CfsmError as ApiError }

/**
 * A history response and what it was asked for, in the theme's own shape.
 * CFSM 的 /api/history/all 不给 cpu_max / net_rx_max / minutes / step，
 * 对应功能（峰值带、在线率条）因此为空。
 */
export type HistoryPoint = {
  ts: number
  cpu: number
  mem_used: number
  disk_used: number
  net_rx: number
  net_tx: number
  cpu_max?: number
  net_rx_max?: number
  net_tx_max?: number
  minutes?: number
  swap_used?: number
  tcp?: number
  udp?: number
  procs?: number
}
// `latency` is the bucket's median round trip, null when every probe in it timed
// out. `band` is the range its answers spanned, absent when they spanned nothing.
// `loss` is the percentage that timed out, absent when none did.
export type HistoryPingPoint = {
  task_id: number
  ts: number
  latency: number | null
  band?: [number, number]
  loss?: number
}
/** Probe names by id, sent alongside the samples they label. */
export type HistoryProbes = Record<string, string>
/**
 * Proportion of the whole window each probe lost, by id, absent for probes that
 * lost nothing. CFSM 的窗口丢包是各行 loss 的均值（近似值）。
 */
export type HistoryLoss = Record<string, number>
/** `step` is the seconds one point covers. CFSM 不提供，恒缺失。 */
export type History = { metrics: HistoryPoint[]; ping: HistoryPingPoint[]; probes: HistoryProbes; loss?: HistoryLoss; step?: number }

/**
 * Throughput, one entry per push, of every node that was reporting in it. Kept
 * by node rather than summed: the summary follows whatever the list is narrowed
 * to -- a group, a country, a search -- and draws the line of exactly those
 * nodes, which a sum taken at arrival could not be split back into. Held beside
 * the stream that feeds it rather than in the tile that draws it: the summary
 * unmounts while a node page is open, so a buffer held there would restart
 * empty on every return.
 *
 * Ten minutes, on a time axis: each entry carries when it was taken from
 * live pushes every two seconds.
 */
export const SPEED_WINDOW = 10 * 60_000
type Speeds = Map<string, { rx: number; tx: number }>
export const speedHistory: { at: number; speeds: Speeds }[] = []

function trimSpeeds(now: number) {
  while (speedHistory.length && speedHistory[0].at < now - SPEED_WINDOW) speedHistory.shift()
}

export function sample(nodes: Node[], at = Date.now()) {
  const speeds: Speeds = new Map()
  for (const n of nodes) {
    if (n.online && n.metrics) speeds.set(n.id, { rx: n.metrics.net_rx, tx: n.metrics.net_tx })
  }
  speedHistory.push({ at, speeds })
  trimSpeeds(at)
}

/** The throughput line of the nodes `ids`: their sum in each entry kept, with its time. */
export function throughput(ids: Iterable<string>): { at: number; rx: number; tx: number }[] {
  const wanted = [...ids]
  return speedHistory.map(({ at, speeds }) => {
    const total = { at, rx: 0, tx: 0 }
    for (const id of wanted) {
      const speed = speeds.get(id)
      if (speed) {
        total.rx += speed.rx
        total.tx += speed.tx
      }
    }
    return total
  })
}

// ---- CFSM 原始服务器缓存：history() 映射自定义探测配置时用 ----

const rawServers = new Map<string, CfsmServer>()
let probeNames: ProbeNames = probeNamesFromConfig({})

/**
 * A history query (`/api/history/all?id=&hours=`), queued two at a time, a
 * 503 tried again shortly, three times at most. The detail page asks once per
 * tab and range; the cards never ask (它们的延迟来自 /api/servers 的窗口
 * 加 WS 累积，见 pingStore.ts），所以 D1 配额只花在详情页上。
 */
const HISTORY_AT_ONCE = 2
const historyQueue: (() => void)[] = []
let historyRunning = 0
function historyPump() {
  while (historyRunning < HISTORY_AT_ONCE && historyQueue.length) {
    historyRunning++
    historyQueue.shift()!()
  }
}

export function history(tab: "resources" | "latency", id: string, hours: number, priority = false, attempt = 0): Promise<History> {
  return new Promise<History>((resolve, reject) => {
    const run = () => {
      const raw = rawServers.get(id)
      const load = raw
        ? fetchHistoryAll(id, hours).then((rows) => mapHistoryRows(rows, raw, probeNames))
        : fetchServerDetail(id).then((server) => {
            rawServers.set(id, server)
            return fetchHistoryAll(id, hours).then((rows) => mapHistoryRows(rows, server, probeNames))
          })
      load
        .then((mapped) => {
          // 详情页只画一半：资源 tab 不要 ping，延迟 tab 不要 metrics。
          const out: CfsmHistory = tab === "latency"
            ? { metrics: [], ping: mapped.ping, probes: mapped.probes, loss: mapped.loss }
            : { metrics: mapped.metrics, ping: [], probes: {}, loss: undefined }
          resolve(out as History)
        }, (e: unknown) => {
          if (e instanceof CfsmError && e.status === 503 && attempt < 3) {
            setTimeout(() => history(tab, id, hours, priority, attempt + 1).then(resolve, reject), 1500 * (attempt + 1))
          } else reject(e)
        })
        .finally(() => {
          historyRunning--
          historyPump()
        })
    }
    // Foreground detail-page queries cut ahead of background backfill.
    if (priority) historyQueue.unshift(run)
    else historyQueue.push(run)
    historyPump()
  })
}

/** A malformed report must not remove every other node from the page. */
export function safeNodes(nodes: Node[]): Node[] {
  const number = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0
  const fields = ["uptime", "cpu", "mem_total", "mem_used", "swap_total", "swap_used", "disk_total", "disk_used",
    "net_rx", "net_tx", "total_rx", "total_tx", "month_rx", "month_tx", "tcp", "udp", "procs"] as const
  return nodes.map((node) => {
    const m = node.metrics
    return !m || (fields.every((key) => number(m[key])) && Array.isArray(m.load) && m.load.length === 3 && m.load.every(number))
      ? node : { ...node, metrics: null }
  })
}

/**
 * Whether two reports of a node say the same thing: every field equal, the
 * metrics and their load averages compared field by field. Two levels deep is
 * all a node has.
 */
function same(a: unknown, b: unknown, depth = 2): boolean {
  if (Object.is(a, b)) return true
  if (!depth || typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], depth - 1))
}

/**
 * The nodes of `next`, each replaced by its object in `previous` when nothing
 * in it changed. Every push parses into all-new objects, so without this no
 * card could tell by identity that its node is as it was, and every card on
 * the page would draw again every two seconds -- an offline one included.
 */
export function reuseNodes(previous: Map<string, Node>, next: Node[]): Node[] {
  return next.map((node) => {
    const old = previous.get(node.id)
    return old && same(old, node) ? old : node
  })
}

/**
 * Live node list from CFSM: /api/config 引导（公开/Turnstile/私有四种组合），
 * /api/servers 取快照，/api/ws + batchUpdate 实时推送，5 秒轮询兜底。
 * 三网延迟的种子窗口（最近 2 小时）随快照一起进 pingStore，WS 样本再往里累积。
 */
export function useNodes() {
  const [nodes, setNodes] = useState<Node[] | null>(() => {
    const cached = readNodesSnapshot<Node>()
    if (!cached) return null
    const safe = safeNodes(cached)
    if (speedHistory.length === 0) sample(safe)
    return safe
  })
  const [error, setError] = useState<string | null>(null)
  // Set when the panel is closed to anonymous callers: send the visitor to /admin to sign in.
  const [closed, setClosed] = useState(false)
  // Set when Turnstile has to be passed before any data can be read.
  const [needsTurnstile, setNeedsTurnstile] = useState(false)
  const [site, setSite] = useState<SiteConfig | null>(null)
  const [bootId, setBootId] = useState(0)
  const reboot = () => setBootId((n) => n + 1)

  useEffect(() => {
    let ws: { close: () => void } | null = null
    let poll: ReturnType<typeof setInterval> | null = null
    let retry: ReturnType<typeof setTimeout> | null = null
    let silent: ReturnType<typeof setTimeout> | null = null

    let previous = new Map<string, Node>()
    const receive = (list: Node[]) => {
      const safe = reuseNodes(previous, safeNodes(list))
      previous = new Map(safe.map((n) => [n.id, n]))
      sample(safe, Date.now())
      // Not mid-way through a palette change, where a full re-render would stall it.
      whenStill("nodes", () => {
        setNodes(safe)
        setError(null)
        setClosed(false)
      })
    }

    let saved = false
    let unsaved: { nodes: Node[] } | null = null
    const record = (nodes: Node[]) => {
      if (saved) {
        unsaved = { nodes }
        return
      }
      saved = true
      recordNodesSnapshot(nodes)
    }
    const save = () => {
      if (unsaved) recordNodesSnapshot(unsaved.nodes)
      unsaved = null
    }

    // Bumped by `pause`: a request started before the page was hidden may fail
    // or land after a fresh one, and neither result describes the page now.
    let epoch = 0
    let names: ProbeNames = probeNames
    let timeoutMinutes = 0

    const fetchOnce = () => {
      const started = epoch
      return fetchServers()
        .then((d) => {
          if (started !== epoch) return
          for (const s of d.servers) rawServers.set(s.id, s)
          seedPingFromServers(d.servers, names)
          const list = d.servers.map((s) => mapServerToNode(s))
          record(list)
          receive(list)
        })
        .catch((e: Error) => {
          if (started !== epoch) return
          if (e instanceof CfsmError && e.status === 0 && ws) return
          setError(e.message)
          if (e instanceof CfsmError && e.status === 401) setClosed(true)
          if (e instanceof CfsmError && e.status === 403) setNeedsTurnstile(true)
        })
    }

    const connect = () => {
      ws = connectCfsmWs({
        scope: "all",
        ids: [],
        timeoutMinutes,
        onBatch: (updates) => {
          if (silent) clearTimeout(silent)
          silent = setTimeout(() => {
            setError("实时数据中断，正在重新连接")
          }, 10_000)
          setNodes((current) => {
            if (!current) return current
            const byId = new Map(current.map((n) => [n.id, n]))
            let changed = false
            for (const u of updates) {
              const prev = byId.get(u.serverId)
              if (!prev) continue
              const next = applySampleToNode(prev, u.data)
              byId.set(u.serverId, next)
              appendPingSample(u.serverId, u.data, u.ts, names)
              changed = true
            }
            if (!changed) return current
            const list = current.map((n) => byId.get(n.id) ?? n)
            const safe = reuseNodes(previous, safeNodes(list))
            previous = new Map(safe.map((n) => [n.id, n]))
            sample(safe, Date.now())
            return safe
          })
          if (poll) {
            clearInterval(poll)
            poll = null
          }
        },
        onStatus: (connected, note) => {
          if (!connected && note === "disconnected") {
            poll ??= setInterval(fetchOnce, 5000)
          }
        },
      })
    }

    const boot = async () => {
      const started = epoch
      let config: SiteConfig | null = null
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          config = await fetchSiteConfig()
          break
        } catch (e) {
          if (e instanceof CfsmError) throw e
          if (attempt === 2) throw new CfsmError(0, "网络连接失败，稍后再试")
          await new Promise((r) => setTimeout(r, 1000))
        }
      }
      if (started !== epoch || !config) return
      setSite(config)
      names = probeNamesFromConfig(config)
      probeNames = names
      timeoutMinutes = config.frontend_ws_timeout_minutes || 0
      if (!config.is_public && !config.authorization) {
        setClosed(true)
        return
      }
      if (siteNeedsTurnstile(config)) {
        setNeedsTurnstile(true)
        return
      }
      setNeedsTurnstile(false)
      await fetchOnce()
      connect()
    }

    // A phone suspends a page it sends to the background and drops its
    // connections without telling it. Back in front, the socket may still read
    // as open while nothing arrives, or close and wait out the retry, either
    // way leaving the figures from before; a request caught in flight fails.
    // So a hidden page lets go of the stream and starts nothing, and a visible
    // one fetches at once and opens a fresh stream.
    const pause = () => {
      save()
      epoch++
      if (ws) {
        ws.close()
        ws = null
      }
      if (poll) clearInterval(poll)
      if (retry) clearTimeout(retry)
      if (silent) clearTimeout(silent)
      poll = retry = silent = null
    }
    const resume = () => {
      pause()
      void boot().catch((e: Error) => {
        setError(e.message)
        if (e instanceof CfsmError && e.status === 401) setClosed(true)
        if (e instanceof CfsmError && e.status === 403) setNeedsTurnstile(true)
      })
    }
    const visibility = () => (document.hidden ? pause() : resume())
    document.addEventListener("visibilitychange", visibility)
    // A reload or a link away does not always hide the page first.
    addEventListener("pagehide", save)
    resume()

    return () => {
      document.removeEventListener("visibilitychange", visibility)
      removeEventListener("pagehide", save)
      pause()
    }
    // Re-run when the Turnstile gate passes (reboot) or the tab returns.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bootId])

  return { nodes, error, closed, needsTurnstile, site, reboot, isAdmin: isAdminLoggedIn() }
}

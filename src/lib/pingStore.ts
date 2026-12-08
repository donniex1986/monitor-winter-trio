// 三网延迟的本地缓存：CFSM 只给最近 2 小时的窗口（/api/servers 的 ping/loss
// 数组，后台开启三网详情时才有），所以卡片和详情页的延迟条不再像原来那样
// 每个节点轮询一次历史接口（D1 配额），而是：
//   - 种子：/api/servers 快照里的 2 小时窗口（最多 20 点）；
//   - 累积：WebSocket batchUpdate 的实时样本，一分钟一个点，最多留 24 小时。
// ping_hours 选 6/24 小时时，条上只有种子 2 小时加页面打开后累积的部分，
// 不会为了凑满而编造或轮询，见 PORTING.md。
//
// 丢包率：窗口里的 loss 行是每桶的丢包百分比，取均值；实时样本里的
// loss_ct/cu/cm 同理；一次超时（latency null）且没有显式 loss 值时按 100% 计。

import { pingConfigured, pingMs, type CfsmServer, type ProbeNames } from "./cfsm.ts"

export type PingPoint = { task_id: number; ts: number; latency: number | null; loss?: number }
export type PingData = { ping?: PingPoint[]; probes?: Record<string, string>; loss?: Record<string, number> }

const PROBE_KEYS = ["ct", "cu", "cm", "bd", "node_1", "node_2", "node_3", "node_4"] as const
const PROBE_ID_BY_KEY: Record<string, number> = { ct: 1, cu: 2, cm: 3, bd: 4, node_1: 5, node_2: 6, node_3: 7, node_4: 8 }
const PROBE_NAME_BY_KEY: Record<string, keyof ProbeNames> = {
  ct: "ct", cu: "cu", cm: "cm", bd: "bd", node_1: "node1", node_2: "node2", node_3: "node3", node_4: "node4",
}

/** 保留 24 小时：页面打开后累积的上限。 */
const KEEP_SECONDS = 24 * 3600
/** 每节点每探测最多保留的点数，防止内存无限增长。 */
const MAX_POINTS_PER_PROBE = 1500

type NodePing = {
  points: Map<number, PingPoint[]> // task_id -> 按 ts 升序的点
  probes: Record<string, string>
  lossSum: Map<number, number>
  lossCount: Map<number, number>
}

const store = new Map<string, NodePing>()
const listeners = new Set<() => void>()
let version = 0

function bump() {
  version++
  listeners.forEach((fn) => fn())
}

export function subscribePingStore(notify: () => void): () => void {
  listeners.add(notify)
  return () => listeners.delete(notify)
}

export function pingStoreVersion(): number {
  return version
}

function nodePing(id: string): NodePing {
  let entry = store.get(id)
  if (!entry) {
    entry = { points: new Map(), probes: {}, lossSum: new Map(), lossCount: new Map() }
    store.set(id, entry)
  }
  return entry
}

function addPoint(entry: NodePing, taskId: number, ts: number, latency: number | null) {
  let list = entry.points.get(taskId)
  if (!list) {
    list = []
    entry.points.set(taskId, list)
  }
  const last = list[list.length - 1]
  if (last && last.ts === ts) {
    last.latency = latency
    return
  }
  // 样本按时间到，基本有序；乱序的插回正确位置。
  if (!last || ts > last.ts) list.push({ task_id: taskId, ts, latency })
  else {
    const i = list.findIndex((p) => p.ts >= ts)
    if (i >= 0 && list[i].ts === ts) list[i].latency = latency
    else list.splice(i < 0 ? list.length : i, 0, { task_id: taskId, ts, latency })
  }
  const cutoff = ts - KEEP_SECONDS
  while (list.length && list[0].ts < cutoff) list.shift()
  if (list.length > MAX_POINTS_PER_PROBE) list.splice(0, list.length - MAX_POINTS_PER_PROBE)
}

function addLoss(entry: NodePing, taskId: number, loss: number) {
  entry.lossSum.set(taskId, (entry.lossSum.get(taskId) ?? 0) + loss)
  entry.lossCount.set(taskId, (entry.lossCount.get(taskId) ?? 0) + 1)
}

/** 用 /api/servers 快照里的 ping/loss 窗口给一个节点播种。 */
export function seedPingFromServers(servers: CfsmServer[], names: ProbeNames) {
  for (const server of servers) {
    if (!server.ping?.length && !server.loss?.length) continue
    const entry = nodePing(server.id)
    for (const key of PROBE_KEYS) {
      const id = PROBE_ID_BY_KEY[key]
      if (key.startsWith("node_") && !server[key as "node_1" | "node_2" | "node_3" | "node_4"]) continue
      let any = false
      for (const row of server.ping ?? []) {
        const v = row[key as "ct" | "cu" | "cm" | "bd" | "node_1" | "node_2" | "node_3" | "node_4"]
        if (!pingConfigured(v)) continue
        if (v === 0) continue
        any = true
        addPoint(entry, id, Math.floor(row.ts / 1000), v === null ? null : pingMs(v))
      }
      for (const row of server.loss ?? []) {
        const loss = row[key as "ct" | "cu" | "cm" | "bd" | "node_1" | "node_2" | "node_3" | "node_4"]
        if (typeof loss === "number" && Number.isFinite(loss)) addLoss(entry, id, loss)
      }
      if (any) entry.probes[id] = names[PROBE_NAME_BY_KEY[key]]
    }
  }
  bump()
}

/** WS 推送的一个实时样本：每探测一个点（只记配置过的探测）。 */
export function appendPingSample(
  serverId: string,
  data: Record<string, unknown>,
  tsSeconds: number,
  names: ProbeNames,
) {
  const entry = store.get(serverId)
  if (!entry) return
  const ts = Math.floor(tsSeconds)
  let changed = false
  for (const key of PROBE_KEYS) {
    const id = PROBE_ID_BY_KEY[key]
    if (!(id in entry.probes) && !pingConfigured(data[`ping_${key}`])) continue
    const v = data[`ping_${key}`]
    if (!pingConfigured(v)) continue
    if (v === 0) continue
    const latency = v === null ? null : pingMs(v)
    addPoint(entry, id, ts, latency)
    entry.probes[id] = names[PROBE_NAME_BY_KEY[key]]
    const loss = data[`loss_${key}`]
    if (typeof loss === "number" && Number.isFinite(loss)) addLoss(entry, id, loss)
    else if (latency === null) addLoss(entry, id, 100)
    changed = true
  }
  if (changed) bump()
}

/** 节点在最近 `hours` 小时内的延迟数据；窗口外不补，只给真实有的。 */
export function getPingData(id: string, hours: number): PingData | null {
  const entry = store.get(id)
  if (!entry) return null
  const since = Date.now() / 1000 - hours * 3600
  const ping: PingPoint[] = []
  for (const [taskId, list] of entry.points) {
    for (const p of list) {
      if (p.ts >= since) ping.push(p)
    }
    void taskId
  }
  if (!ping.length && !Object.keys(entry.probes).length) return null
  ping.sort((a, b) => a.ts - b.ts || a.task_id - b.task_id)
  const loss: Record<string, number> = {}
  for (const [taskId, sum] of entry.lossSum) {
    const count = entry.lossCount.get(taskId) ?? 0
    const mean = count ? sum / count : 0
    if (mean > 0) loss[taskId] = mean
  }
  return { ping, probes: entry.probes, loss: Object.keys(loss).length ? loss : undefined }
}

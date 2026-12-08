/// <reference types="node" />
import assert from "node:assert/strict"
import { groupsOf, safeNodes, sample, speedHistory, throughput, type Node } from "./api.ts"
import {
  currencyCode,
  mapBillingCycle,
  mapHistoryRows,
  mapServerToNode,
  mapTrafficMode,
  parseLoadAvg,
  parseTrafficLimit,
  pingMs,
  type CfsmServer,
  type ProbeNames,
} from "./cfsm.ts"

const node = { id: "b9b95b59-a88c-4063-a0d2-8773207f32a2", metrics: { uptime: 100, cpu: 1, load: [0.1, 0.2, 0.3],
  mem_total: 1024, mem_used: 512, swap_total: 0, swap_used: 0, disk_total: 2048, disk_used: 1024,
  net_rx: 10, net_tx: 20, total_rx: 100, total_tx: 200, month_rx: 50, month_tx: 100,
  tcp: 3, udp: 4, procs: 20 } } as Node
assert.equal(safeNodes([node])[0], node)
for (const patch of [{ load: null }, { load: [1, "bad", 3] }, { cpu: "bad" }, { net_rx: Infinity }]) {
  const bad = { ...node, metrics: { ...node.metrics, ...patch } } as unknown as Node
  const result = safeNodes([bad, node])
  assert.equal(result[0].metrics, null)
  assert.equal(result[1], node)
}
console.log("invalid live reports are isolated")

// Tabs follow the node order; ungrouped nodes and a panel without the field add none.
assert.deepEqual(groupsOf([{ group: "东京" }, { group: "" }, {}, { group: "香港" }, { group: "东京" }]), ["东京", "香港"])
console.log("groups follow the node order")

// Throughput is kept per node, so any selection of them has its own line, and a
// node that is not reporting adds nothing to it.
const live = (id: string, rx: number) => ({ ...node, id, online: true, metrics: { ...node.metrics!, net_rx: rx, net_tx: 0 } }) as Node
sample([live("a", 5), live("b", 7), { ...live("c", 9), online: false }])
sample([live("b", 1)])
assert.equal(speedHistory.length, 2)
assert.deepEqual(throughput(["a", "b", "c"]).map((s) => s.rx), [12, 1])
assert.deepEqual(throughput(["a"]).map((s) => s.rx), [5, 0])
assert.deepEqual(throughput([]).map((s) => s.rx), [0, 0])
console.log("throughput is kept per node")

// ---- CFSM field mapping ----

const names: ProbeNames = { ct: "电信", cu: "联通", cm: "移动", bd: "BGP", node1: "节点 1", node2: "节点 2", node3: "节点 3", node4: "节点 4" }

// The live /api/servers object for the boss's Hong Kong node (2026-12-08).
const hk: CfsmServer = {
  id: "b9b95b59-a88c-4063-a0d2-8773207f32a2",
  name: "🇭🇰香港",
  server_group: "香港🇭🇰",
  region: "HK",
  price: "43.21",
  billing_cycle: "year",
  currency: "¥",
  expire_date: "2027-06-15",
  traffic_limit: "",
  traffic_calc_type: "total",
  reset_day: 1,
  is_hidden: "0",
  sort_order: 0,
  is_online: true,
  cpu: 34.874,
  load_avg: "2.50 2.91 3.11",
  ram_total: 488,
  ram_used: 93.76666666666667,
  swap_total: 0,
  swap_used: 0,
  disk_total: 4988,
  disk_used: 337,
  net_in_speed: 18287,
  net_out_speed: 17718,
  net_rx: 17833675691,
  net_tx: 17718479158,
  net_rx_monthly: 23041085023,
  net_tx_monthly: 22894918190,
  tcp_conn: 46,
  udp_conn: 9,
  processes: 16,
  cpu_cores: 1,
  cpu_info: "Intel(R) Xeon(R) Gold 6252 CPU @ 2.10GHz",
  arch: "amd64",
  os: "Debian GNU/Linux 12 (bookworm)",
  kernel_version: "6.1.0-50-amd64",
  agent_version: "v1.1.3",
  boot_time: "1794562723220",
  last_updated: 1796729247489,
  ping_ct: 24,
  ping_cu: 21,
  ping_cm: 32,
  ping_bd: false,
  loss_ct: 0,
  loss_cu: 16,
  loss_cm: 0,
  loss_bd: false,
}
const mapped = mapServerToNode(hk)
assert.equal(mapped.id, hk.id)
assert.equal(mapped.name, "🇭🇰香港")
assert.equal(mapped.country, "HK")
assert.equal(mapped.group, "香港🇭🇰")
assert.equal(mapped.public, true)
assert.equal(mapped.online, true)
assert.equal(mapped.price, 43.21)
assert.equal(mapped.currency, "CNY")
assert.equal(mapped.billing_cycle, "yearly")
assert.equal(mapped.expires_at, "2027-06-15")
assert.equal(mapped.traffic_limit, 0)
assert.equal(mapped.traffic_mode, "sum")
assert.equal(mapped.traffic_reset_day, 1)
assert.equal(mapped.traffic_base, 1024)
// Memory and disk arrive in MB; the theme works in bytes.
assert.equal(mapped.metrics!.mem_total, 488 * 1024 * 1024)
assert.equal(mapped.metrics!.disk_total, 4988 * 1024 * 1024)
assert.equal(mapped.metrics!.mem_used, 93.76666666666667 * 1024 * 1024)
assert.deepEqual(mapped.metrics!.load, [2.5, 2.91, 3.11])
assert.equal(mapped.metrics!.net_rx, 18287)
assert.equal(mapped.metrics!.tcp, 46)
assert.equal(mapped.metrics!.procs, 16)
assert.equal(mapped.month_rx, 23041085023)
assert.equal(mapped.month_used, 23041085023 + 22894918190)
assert.equal(mapped.day_rx, undefined)
assert.equal(mapped.day_tx, undefined)
assert.equal(mapped.virt, "none")
console.log("live Hong Kong server maps to a node")

// A node that never reported has no metrics.
const fresh = mapServerToNode({ ...hk, id: "fresh", last_updated: 0, is_online: false })
assert.equal(fresh.metrics, null)
assert.equal(fresh.online, false)
assert.equal(fresh.last_seen_ago, null)
console.log("a node that never reported has no metrics")

// Field parsers.
assert.deepEqual(parseLoadAvg("0.10 0.20 0.30"), [0.1, 0.2, 0.3])
assert.deepEqual(parseLoadAvg("0.10\n0.20\n0.30"), [0.1, 0.2, 0.3])
assert.deepEqual(parseLoadAvg(undefined), [0, 0, 0])
assert.equal(parseTrafficLimit(1024), 1024 * 1024 ** 3)
assert.equal(parseTrafficLimit("1TB"), 1024 ** 4)
assert.equal(parseTrafficLimit("500MB"), 500 * 1024 ** 2)
assert.equal(parseTrafficLimit(""), 0)
assert.equal(parseTrafficLimit(undefined), 0)
assert.equal(currencyCode("¥"), "CNY")
assert.equal(currencyCode("$"), "USD")
assert.equal(currencyCode("HK$"), "HKD")
assert.equal(currencyCode("€"), "EUR")
assert.equal(currencyCode("£"), "GBP")
assert.equal(currencyCode("₩"), "KRW")
assert.equal(mapBillingCycle("month"), "monthly")
assert.equal(mapBillingCycle("half_year"), "semiannual")
assert.equal(mapBillingCycle("two_years"), "biennial")
assert.equal(mapBillingCycle("four_years"), "48m")
assert.equal(mapTrafficMode("ul"), "up")
assert.equal(mapTrafficMode("max"), "max")
assert.equal(mapTrafficMode("total"), "sum")
assert.equal(pingMs(24), 24)
assert.equal(pingMs(0), null)
assert.equal(pingMs(false), null)
assert.equal(pingMs("false"), null)
assert.equal(pingMs(null), null)
console.log("field parsers handle the panel's shapes")

// History rows: MB to bytes, ping values, loss averaging.
const rows = [
  { timestamp: 1796728889966, cpu: 30, ram_used: 100, disk_used: 300, net_in_speed: 1000, net_out_speed: 900, swap_used: 0, tcp_conn: 10, udp_conn: 2, processes: 5, ping_ct: 24, ping_cu: 21, ping_cm: 32, ping_bd: false, loss_ct: 0, loss_cu: 0, loss_cm: 0, loss_bd: false },
  { timestamp: 1796728949966, cpu: 31, ram_used: 101, disk_used: 301, net_in_speed: 1100, net_out_speed: 950, swap_used: 0, tcp_conn: 11, udp_conn: 2, processes: 5, ping_ct: null, ping_cu: 19, ping_cm: 0, ping_bd: false, loss_ct: 100, loss_cu: 16, loss_cm: 0, loss_bd: false },
]
const history = mapHistoryRows(rows, hk, names)
assert.equal(history.metrics.length, 2)
assert.equal(history.metrics[0].ts, 1796728889)
assert.equal(history.metrics[0].mem_used, 100 * 1024 * 1024)
assert.equal(history.metrics[0].net_rx, 1000)
assert.deepEqual(history.probes, { 1: "电信", 2: "联通", 3: "移动" })
const ct = history.ping.filter((p) => p.task_id === 1)
assert.equal(ct.length, 2)
assert.equal(ct[0].latency, 24)
assert.equal(ct[1].latency, null) // null in the row is a timeout
const cm = history.ping.filter((p) => p.task_id === 3)
assert.equal(cm.length, 1) // 0 means no data: no point
assert.equal(cm[0].latency, 32)
assert.equal(history.ping.some((p) => p.task_id === 4), false) // bd not configured
assert.equal(history.loss?.[1], 50) // mean of 0 and 100
assert.equal(history.loss?.[2], 8) // mean of 0 and 16
assert.equal(history.loss?.[3], undefined) // no loss at all
console.log("history rows map to the theme's shape")

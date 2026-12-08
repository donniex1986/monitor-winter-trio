// A stand-in CFSM panel for theme previews, run in the visitor's browser:
// loaded first in the theme's own page, it answers the reads a theme may make
// from generated data in the shapes CFSM 2.8.8 Beta1 returns, through fetch,
// XMLHttpRequest and WebSocket. Values follow the clock, so a theme polling or
// listening on the socket sees them move. When the panel's public API changes,
// this file changes with it.
//
// Nothing here reaches the network: the site is static files only, which
// Cloudflare Pages serves without counting requests, whereas a server-side
// stand-in is billed for every poll a theme makes. Wrapped in a function so no
// name leaks into the theme's scope.
//
// Operator settings (theme_options) live in localStorage under `demo:config`,
// which scripts/dev-demo.js presets from `?config={...}` and which a
// POST /api/theme_options (the theme's "保存为全站默认") writes back.

(() => {
  "use strict"

  const GiB = 1 << 30
  const MiB = 1 << 20

  // Deterministic noise in [0, 1) from integers, so a metric at a given second is
  // the same for every request.
  function noise(...xs) {
    let h = 2166136261
    for (const x of xs) h = Math.imul(h ^ (x | 0), 16777619) ^ (h >>> 13)
    return ((h >>> 0) % 100000) / 100000
  }

  // name, country, group, cycle (CFSM), currency symbol, price, expires (days
  // from today or null), remark, state
  const SEED = [
    ["东京 · 软银", "JP", "亚洲", "month", "¥", 29.9, 12, "", "ok"],
    ["香港 · CMI", "HK", "亚洲", "quarter", "HK$", 120, 0, "", "ok"],
    ["新加坡", "SG", "亚洲", "year", "$", 49.99, -3, "", "offline"],
    ["首尔", "KR", "亚洲", "five_years", "₩", 150000, 900, "", "ok"],
    ["洛杉矶 · CN2 GIA", "US", "美洲", "year", "$", 39.9, 397, "", "ok"],
    ["圣何塞", "US", "美洲", "month", "$", 120, null, "", "ok"],
    ["达拉斯 · 一个名字特别特别长的节点用来测试截断", "US", "美洲", "month", "$", 5, 40, "", "ok"],
    ["法兰克福", "DE", "欧洲", "two_years", "€", 79, 500, "", "ok"],
    ["阿姆斯特丹", "NL", "欧洲", "half_year", "€", 18, 60, "", "fresh"],
    ["伦敦", "GB", "欧洲", "three_years", "£", 99, 1000, "", "ok"],
    ["悉尼", "AU", "", "month", "A$", 8.5, 20, "", "ok"],
    ["家里的 NAS", "CN", "", "year", "¥", 0, null, "", "ok"],
  ]
  // Thirty nodes: the seed list, then numbered copies to show a long page.
  const NODES = Array.from({ length: 30 }, (_, i) => {
    const s = SEED[i % SEED.length]
    return {
      id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
      seed: s,
      name: i < SEED.length ? s[0] : `${s[0]} ${Math.floor(i / SEED.length) + 1}`,
    }
  })

  function today() {
    return new Date().toISOString().slice(0, 10)
  }
  function plusDays(days) {
    return new Date(Date.now() + days * 86400e3).toISOString().slice(0, 10)
  }

  // A metric sample for node `id` at second `t`.
  function sample(id, t) {
    const day = Math.sin(((t % 86400) / 86400) * 2 * Math.PI)
    const n = (k) => noise(id, k, Math.floor(t / 2))
    const cpu = Math.min(100, 5 + 20 * (1 + day) * noise(id, 1) + 15 * n(2))
    const rx = Math.round((2e5 + 3e6 * noise(id, 3) * (1 + day)) * (0.5 + n(4)))
    const tx = Math.round(rx * (0.3 + noise(id, 5)))
    return { cpu, rx, tx }
  }

  // Fixed sizes per node, shared by the snapshot and its history.
  function sizes(id) {
    return {
      memTotal: (1 + Math.floor(noise(id, 6) * 8)) * GiB,
      diskTotal: (20 + Math.floor(noise(id, 7) * 200)) * GiB,
    }
  }

  // Seconds since the node last reported: an offline node stopped five hours ago.
  const OFFLINE_FOR = 5 * 3600

  function numericId(n) {
    return NODES.indexOf(n) + 1
  }

  // The live metrics merged into a server object, in CFSM's units:
  // memory and disk in MB, traffic in bytes, load as "a b c".
  function liveMetrics(n, nowMs) {
    const id = numericId(n)
    const state = n.seed[8]
    if (state !== "ok") return null
    const { memTotal, diskTotal } = sizes(id)
    const now = Math.floor(nowMs / 1000)
    const s = sample(id, now)
    const month = 2 * Math.round(noise(id, 8) * 400) * GiB
    const total = month * 6
    return {
      cpu: s.cpu,
      load_avg: `${(s.cpu / 50).toFixed(2)} ${(s.cpu / 60).toFixed(2)} ${(s.cpu / 70).toFixed(2)}`,
      ram_total: Math.round(memTotal / MiB),
      ram_used: Math.round((memTotal * (0.2 + 0.5 * noise(id, 9))) / MiB),
      swap_total: 1024,
      swap_used: Math.round(102.4),
      disk_total: Math.round(diskTotal / MiB),
      disk_used: Math.round((diskTotal * (0.1 + 0.8 * noise(id, 10))) / MiB),
      net_in_speed: s.rx,
      net_out_speed: s.tx,
      net_rx: total,
      net_tx: total / 2,
      net_rx_monthly: month,
      net_tx_monthly: month / 2,
      tcp_conn: 20 + id,
      udp_conn: 5,
      processes: 90 + id,
      ping_ct: Math.round(20 + 30 * noise(id, 1)),
      ping_cu: Math.round(20 + 30 * noise(id, 2)),
      ping_cm: Math.round(30 + 40 * noise(id, 3)),
      ping_bd: false,
      loss_ct: 0,
      loss_cu: noise(id, 4) < 0.1 ? 16 : 0,
      loss_cm: 0,
      loss_bd: false,
      ping_node_1: false,
      ping_node_2: false,
      ping_node_3: false,
      ping_node_4: false,
      loss_node_1: false,
      loss_node_2: false,
      loss_node_3: false,
      loss_node_4: false,
      boot_time: String(nowMs - 30 * 86400e3 - (nowMs % 86400e3)),
      last_updated: nowMs,
    }
  }

  // Twenty points over the last two hours, as /api/servers returns them when
  // three-net details are on.
  function pingWindow(n, nowMs) {
    const id = numericId(n)
    const state = n.seed[8]
    if (state !== "ok") return { ping: [], loss: [] }
    const ping = []
    const loss = []
    for (let i = 19; i >= 0; i--) {
      const ts = nowMs - i * 360000
      const t = Math.floor(ts / 1000)
      const row = { ts, ct: Math.round(20 + 30 * noise(id, 1, t)), cu: Math.round(20 + 30 * noise(id, 2, t)), cm: Math.round(30 + 40 * noise(id, 3, t)), bd: false, node_1: false, node_2: false, node_3: false, node_4: false }
      ping.push(row)
      const lostCu = noise(id, 4, t) < 0.1
      loss.push({ ts, ct: 0, cu: lostCu ? 16 : 0, cm: 0, bd: false, node_1: false, node_2: false, node_3: false, node_4: false })
    }
    return { ping, loss }
  }

  function server(n, nowMs) {
    const id = numericId(n)
    const [, country, group, cycle, currency, price, expires, , state] = n.seed
    const { memTotal, diskTotal } = sizes(id)
    const metrics = liveMetrics(n, nowMs)
    const online = state !== "offline"
    const win = pingWindow(n, nowMs)
    return {
      id: n.id,
      name: n.name,
      server_group: group,
      region: country,
      tags: "",
      price: String(price),
      billing_cycle: cycle,
      auto_renewal: "0",
      currency,
      expire_date: expires === null ? "" : plusDays(expires),
      traffic_limit: 1024,
      traffic_calc_type: "total",
      traffic_alert_percent: null,
      traffic_alert_state: null,
      interface: "",
      reset_day: 1,
      collect_interval: 0,
      report_interval: 60,
      wss_report_interval: 2,
      connection_mode: "auto",
      ping_mode: "tcp",
      custom_ct: "",
      custom_cu: "",
      custom_cm: "",
      custom_bd: "",
      node_1: "",
      node_2: "",
      node_3: "",
      node_4: "",
      rx_correction: null,
      tx_correction: null,
      offline_notify_disabled: "0",
      is_hidden: "0",
      sort_order: id,
      history_partition_id: 1,
      timestamp: nowMs - 200 * 86400e3,
      ip_v4: "1",
      ip_v6: "0",
      is_online: online,
      ...(metrics ?? {
        cpu: 0, load_avg: "0.00 0.00 0.00",
        ram_total: Math.round(memTotal / MiB), ram_used: 0,
        swap_total: 1024, swap_used: 0,
        disk_total: Math.round(diskTotal / MiB), disk_used: 0,
        net_in_speed: 0, net_out_speed: 0, net_rx: 0, net_tx: 0,
        net_rx_monthly: 0, net_tx_monthly: 0,
        tcp_conn: 0, udp_conn: 0, processes: 0,
        ping_ct: false, ping_cu: false, ping_cm: false, ping_bd: false,
        loss_ct: false, loss_cu: false, loss_cm: false, loss_bd: false,
        ping_node_1: false, ping_node_2: false, ping_node_3: false, ping_node_4: false,
        loss_node_1: false, loss_node_2: false, loss_node_3: false, loss_node_4: false,
        boot_time: "0", last_updated: state === "fresh" ? 0 : nowMs - OFFLINE_FOR * 1000,
      }),
      ...(state === "ok" ? win : { ping: [], loss: [] }),
      agent_version: "v1.1.3",
      cpu_cores: 1 + (id % 4),
      cpu_info: "AMD EPYC 9654 96-Core Processor",
      arch: "x86_64",
      os: "Debian GNU/Linux 13 (trixie)",
      kernel_version: "6.12.0-amd64",
    }
  }

  const config = () => {
    let themeOptions = {}
    try {
      const saved = localStorage.getItem("demo:config")
      if (saved) themeOptions = JSON.parse(saved)
    } catch {}
    return {
      version: "2.8.8 Beta1",
      is_public: true,
      authorization: false,
      turnstile_enabled: false,
      turnstile_login_enabled: false,
      turnstile_site_key: "",
      custom_ct_name: "电信",
      custom_cu_name: "联通",
      custom_cm_name: "移动",
      custom_bd_name: "BGP",
      node_1_name: "Node 1",
      node_2_name: "Node 2",
      node_3_name: "Node 3",
      node_4_name: "Node 4",
      site_title: "主题预览",
      display_mode: "ring",
      preferred_theme: "auto",
      default_language: "auto",
      frontend_ws_timeout_minutes: 0,
      long_history_points: 120,
      latency_window: { points: 20, hours: 2 },
      theme_options: themeOptions,
      verified: false,
      turnstile_verified: null,
    }
  }

  const snapshot = () => {
    const nowMs = Date.now()
    const servers = NODES.map((n) => server(n, nowMs))
    const online = servers.filter((s) => s.is_online).length
    return {
      servers,
      stats: {
        total: servers.length,
        online,
        offline: servers.length - online,
        globalSpeedIn: servers.reduce((t, s) => t + (s.net_in_speed || 0), 0),
        globalSpeedOut: servers.reduce((t, s) => t + (s.net_out_speed || 0), 0),
        globalNetTx: servers.reduce((t, s) => t + (s.net_tx || 0), 0),
        globalNetRx: servers.reduce((t, s) => t + (s.net_rx || 0), 0),
      },
      regionStats: servers.reduce((acc, s) => {
        acc[s.region] = (acc[s.region] || 0) + 1
        return acc
      }, {}),
      sysConfig: {
        show_price: true,
        show_expire: true,
        show_tf: true,
        show_three_net_details: true,
        custom_ct_name: "电信",
        custom_cu_name: "联通",
        custom_cm_name: "移动",
        custom_bd_name: "BGP",
        node_1_name: "Node 1",
        node_2_name: "Node 2",
        node_3_name: "Node 3",
        node_4_name: "Node 4",
        display_mode: "ring",
        latency_window: { points: 20, hours: 2 },
      },
    }
  }

  // History rows in CFSM's shape: one row per bucket, memory and disk in MB,
  // ping as a number, null on timeout, false where the probe is not configured.
  function history(n, url) {
    const q = url.searchParams
    const hours = Math.min(Math.max(Number(q.get("hours")) || 6, 0.167), 168)
    const step = hours <= 24 ? 60 : 300
    const now = Math.floor(Date.now() / 1000)
    const since = Math.floor((now - hours * 3600) / step) * step
    const state = n.seed[8]
    const until = state === "fresh" ? since - 1 : state === "offline" ? now - OFFLINE_FOR : now
    const id = numericId(n)
    const { memTotal, diskTotal } = sizes(id)
    const rows = []
    for (let ts = since; ts <= until; ts += step) {
      const s = sample(id, ts)
      const row = {
        timestamp: ts * 1000,
        cpu: s.cpu,
        ram_used: Math.round((memTotal * (0.3 + 0.2 * noise(id, ts, 12))) / MiB),
        disk_used: Math.round((diskTotal * (0.1 + 0.8 * noise(id, 10))) / MiB),
        net_in_speed: s.rx,
        net_out_speed: s.tx,
        swap_used: Math.round((GiB * (0.08 + 0.04 * noise(id, ts, 13))) / MiB),
        tcp_conn: Math.round(18 + id + 4 * noise(id, ts, 14)),
        udp_conn: Math.round(4 + 2 * noise(id, ts, 15)),
        processes: Math.round(88 + id + 4 * noise(id, ts, 16)),
      }
      for (const [task, base] of [[1, 30], [2, 30], [3, 40]]) {
        const key = task === 1 ? "ct" : task === 2 ? "cu" : "cm"
        if (noise(id, ts, task) < 0.03) {
          row[`ping_${key}`] = null
          row[`loss_${key}`] = 100
          continue
        }
        const evening = Math.max(0, Math.cos(((((ts / 3600 + 8) % 24) - 21) / 24) * 2 * Math.PI)) ** 3
        row[`ping_${key}`] = Math.round(base * task + 40 * noise(id, task) * (1 + 0.35 * evening) + 10 * noise(id, ts, task, 1))
        row[`loss_${key}`] = noise(id, ts, task, 7) < 0.1 ? 16 : 0
      }
      row.ping_bd = false
      row.loss_bd = false
      rows.push(row)
    }
    return rows
  }

  // ---- routing ----

  const json = (body) => ({ status: 200, type: "application/json", body: JSON.stringify(body) })
  const text = (status, body) => ({ status, type: "text/plain; charset=utf-8", body })

  // The panel's answer to a request for `url`, or null for one that is not the
  // panel's to answer and goes out as usual.
  function answer(method, url, body) {
    if (url.origin !== location.origin || !url.pathname.startsWith("/api/")) return null
    const path = url.pathname
    if (path === "/api/theme_options" && method.toUpperCase() === "POST") {
      try {
        const parsed = typeof body === "string" ? JSON.parse(body) : body
        if (parsed && typeof parsed === "object") localStorage.setItem("demo:config", JSON.stringify(parsed))
      } catch {}
      return json({ ok: true })
    }
    if (method.toUpperCase() !== "GET") return text(403, "这是主题预览站，不能修改设置")
    if (path === "/api/config") return json(config())
    if (path === "/api/servers") return json(snapshot())
    if (path === "/api/server") {
      const target = NODES.find((n) => n.id === url.searchParams.get("id"))
      return target ? json(server(target, Date.now())) : text(404, "找不到这个节点")
    }
    if (path === "/api/history/all") {
      const target = NODES.find((n) => n.id === url.searchParams.get("id"))
      if (!target) return text(404, "找不到这个节点")
      const hours = Number(url.searchParams.get("hours")) || 6
      if (hours > 24) return text(401, "需要登录后查看")
      return json(history(target, url))
    }
    if (path === "/api/ws") return text(426, "需要 WebSocket")
    return text(404, "主题预览站没有这个接口")
  }

  // Against the document's base, as the browser resolves a relative address.
  const resolve = (url) => new URL(url, document.baseURI)

  // Read off the arguments rather than through `new Request`, which would take
  // the body of a Request passed in and leave nothing for the native fetch.
  const nativeFetch = window.fetch
  window.fetch = function fetch(input, init) {
    let a = null
    try {
      const request = input instanceof Request ? input : null
      a = answer(init?.method ?? request?.method ?? "GET", resolve(request ? request.url : String(input)), init?.body ?? request?.body)
    } catch {}
    if (!a) return nativeFetch.call(this, input, init)
    return Promise.resolve(new Response(a.body, { status: a.status, headers: { "content-type": a.type } }))
  }

  // The answer is served from a blob URL, so every part of the native object
  // works as usual. A blob always answers 200: refusals and unknown paths keep
  // their text but not their status, which only writes and mistakes ever see.
  // `open` resolves the blob URL, so it is revoked at once.
  const NativeXHR = window.XMLHttpRequest
  window.XMLHttpRequest = class XMLHttpRequest extends NativeXHR {
    open(method, url, ...rest) {
      const a = answer(method, resolve(url))
      if (!a) return super.open(method, url, ...rest)
      const blob = URL.createObjectURL(new Blob([a.body], { type: a.type }))
      super.open("GET", blob, ...rest)
      URL.revokeObjectURL(blob)
    }
  }

  // ---- the socket ----

  // Pushes a batchUpdate every two seconds like the panel's Durable Object,
  // the first at once: one sample per online node, in the shape
  // { type:"batchUpdate", updates:[{ serverId, samples:[{ ts, data }] }] }.
  // The theme sends { type:"subscribe", scope:"all", ids } after opening; the
  // stand-in accepts any subscription and pushes everything.
  class PreviewSocket extends EventTarget {
    constructor(url) {
      super()
      Object.assign(this, {
        url: url.href.replace(/^http/, "ws"), readyState: 0, binaryType: "blob", protocol: "", extensions: "", bufferedAmount: 0,
        onopen: null, onmessage: null, onerror: null, onclose: null,
      })
      setTimeout(() => {
        if (this.readyState !== 0) return
        this.readyState = 1
        this._emit(new Event("open"))
        this._push()
        this._timer = setInterval(() => this._push(), 2000)
      })
    }
    _emit(event) {
      this.dispatchEvent(event)
      this[`on${event.type}`]?.call(this, event)
    }
    _push() {
      if (this.readyState !== 1) return
      const nowMs = Date.now()
      const updates = NODES.filter((n) => n.seed[8] === "ok").map((n) => {
        const data = liveMetrics(n, nowMs)
        return { serverId: n.id, samples: [{ ts: Math.floor(nowMs / 1000), data }] }
      })
      const frame = JSON.stringify({ type: "batchUpdate", updates, ts: Math.floor(nowMs / 1000) })
      this._emit(new MessageEvent("message", { data: frame, origin: new URL(this.url).origin }))
    }
    send() {
      if (this.readyState === 0) throw new DOMException("Still in CONNECTING state.", "InvalidStateError")
    }
    close(code = 1000, reason = "") {
      if (this.readyState >= 2) return
      this.readyState = 2
      clearInterval(this._timer)
      setTimeout(() => {
        this.readyState = 3
        this._emit(new CloseEvent("close", { code, reason, wasClean: true }))
      })
    }
  }
  for (const [i, name] of ["CONNECTING", "OPEN", "CLOSING", "CLOSED"].entries()) PreviewSocket.prototype[name] = i

  // A Proxy rather than a subclass, so a socket elsewhere is the native one and
  // `WebSocket.OPEN` and the like still read from the native class. A stand-in
  // passes `instanceof WebSocket` as well.
  window.WebSocket = new Proxy(window.WebSocket, {
    get(Native, key) {
      if (key === Symbol.hasInstance) return (v) => v instanceof PreviewSocket || v instanceof Native
      return Reflect.get(Native, key)
    },
    construct(Native, args, newTarget) {
      const url = resolve(args[0])
      const panel = url.host === location.host && url.pathname === "/api/ws"
      return panel ? new PreviewSocket(url) : Reflect.construct(Native, args, newTarget)
    },
  })

  // Themes link to the panel's sign-in page, which a preview does not have: the
  // static host answers /admin with the theme's own page, stopped here before
  // the theme starts.
  if (/^\/admin(\/|$)/.test(location.pathname)) {
    window.stop()
    document.documentElement.innerHTML = "<head><meta charset=utf-8><meta name=viewport content='width=device-width'></head>"
      + "<body style='font:15px/1.6 system-ui,sans-serif;padding:16px'>这是主题预览站，没有后台。把主题装到你自己的面板上，再在那里登录。</body>"
  }
})()

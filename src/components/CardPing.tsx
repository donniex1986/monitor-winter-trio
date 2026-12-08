import { createContext, memo, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"

import { getPingData, pingStoreVersion, subscribePingStore, type PingData } from "@/lib/pingStore"
import { blockTier, MID_MS, SLOW_MS } from "@/lib/latency"
import { cn } from "@/lib/utils"

/**
 * Each node's latency to a few probes -- 电信, 联通, 移动 by default -- on its
 * card and on its page: the latest round trip, a strip of the last hour (or
 * whatever the operator picked) in which a darker block is a slower stretch,
 * and the window's loss. Asked for in issue #2: "which hours were slowest".
 *
 * CFSM 只给最近 2 小时的窗口（/api/servers 的 ping/loss 数组，后台开启三网
 * 详情时才有），所以这里不再每个节点轮询一次历史接口：数据来自 pingStore，
 * 种子是快照里的 2 小时窗口，实时样本由 WebSocket 累积。ping_hours 选 6/24
 * 小时时，条上只有种子 2 小时加页面打开后累积的部分，不会编造，见 PORTING.md。
 */

export type { PingData }
export type PingPoint = NonNullable<PingData["ping"]>[number]

export type PingSettings = { show: boolean; probes: string; hours: number }
export const PingConfig = createContext<PingSettings>({ show: false, probes: "", hours: 1 })

/** How many blocks the strip is drawn in. */
const SLOTS = 30

type Entry = { data: PingData | null; at: number; failed: boolean }
const EMPTY_RANKS: ReadonlyMap<string, number | null> = new Map()

/**
 * The latency history of node `id` from the shared ping store, refreshed as
 * live samples arrive. Pauses while the tab is hidden (the store itself stops
 * receiving then, as the socket is closed).
 */
export function useNodePing(id: string, hours: number, active: boolean): Entry | undefined {
  const version = useSyncExternalStore(
    (notify) => {
      if (!active) return () => {}
      return subscribePingStore(notify)
    },
    () => (active ? pingStoreVersion() : 0),
  )
  return useMemo(() => {
    if (!active) return undefined
    void version
    const data = getPingData(id, hours)
    return { data, at: Date.now(), failed: false }
  }, [active, id, hours, version])
}

/**
 * Mean latest round trip (ms) per node for latency sorting, or Infinity when
 * every chosen probe timed out. Idle unless `active`.
 */
export function usePingRanks(ids: string[], active: boolean, settings: PingSettings): ReadonlyMap<string, number | null> {
  const { show, probes, hours } = settings
  const enabled = active && show
  const version = useSyncExternalStore(
    (notify) => {
      if (!enabled) return () => {}
      return subscribePingStore(notify)
    },
    () => (enabled ? pingStoreVersion() : 0),
  )
  const idsKey = enabled ? ids.join(",") : ""
  return useMemo(() => {
    if (!enabled || !idsKey) return EMPTY_RANKS
    // `version` forces recalculation whenever the store changes.
    void version
    const map = new Map<string, number | null>()
    for (const id of idsKey.split(",")) {
      const entry = getPingData(id, hours)
      const lines = probeLines(entry, probes, hours)
      if (!lines.length) continue
      const answered = lines.map((l) => l.latest).filter((v): v is number => typeof v === "number")
      const timeouts = lines.filter((l) => l.latest === null).length
      if (answered.length) {
        // Penalise timed-out probes so a dropped slowest carrier never ranks a
        // partially broken node ahead of a healthy one.
        const mean = answered.reduce((sum, v) => sum + v, 0) / answered.length
        map.set(id, timeouts * 10_000 + mean)
      } else if (timeouts > 0) {
        map.set(id, Infinity)
      }
    }
    return map
  }, [enabled, idsKey, version, probes, hours])
}

export type CarrierSummary = {
  name: string
  /** Fleet median latest latency in ms across reporting nodes, or null if all timed out. */
  medianMs: number | null
  samples: number
}

/**
 * Aggregates fleet-wide median latency per carrier probe (e.g. 电信 / 联通 / 移动)
 * from the shared ping store.
 */
export function useFleetPingSummary(ids: string[], active: boolean): CarrierSummary[] {
  const { show, probes, hours } = useContext(PingConfig)
  const enabled = active && show
  const version = useSyncExternalStore(
    (notify) => {
      if (!enabled) return () => {}
      return subscribePingStore(notify)
    },
    () => (enabled ? pingStoreVersion() : 0),
  )
  const idsKey = enabled ? ids.join(",") : ""
  return useMemo(() => {
    if (!enabled || !idsKey) return []
    void version
    const order: string[] = []
    const buckets = new Map<string, { values: number[]; timeouts: number }>()
    for (const id of idsKey.split(",")) {
      const entry = getPingData(id, hours)
      const lines = probeLines(entry, probes, hours)
      for (const l of lines) {
        let bucket = buckets.get(l.name)
        if (!bucket) {
          bucket = { values: [], timeouts: 0 }
          buckets.set(l.name, bucket)
          order.push(l.name)
        }
        if (typeof l.latest === "number") bucket.values.push(l.latest)
        else if (l.latest === null) bucket.timeouts++
      }
    }
    return order.slice(0, 3).map((name) => {
      const b = buckets.get(name)!
      return {
        name,
        medianMs: median(b.values),
        samples: b.values.length + b.timeouts,
      }
    })
  }, [enabled, idsKey, version, probes, hours])
}

export type ProbeLine = {
  id: number
  name: string
  /** Latest round trip in ms, null for a timeout, undefined when no samples exist in the window. */
  latest: number | null | undefined
  loss: number
  /** One block per slot: its median, null for a timeout, undefined for no data. */
  slots: (number | null | undefined)[]
  /** Window start timestamp in unix seconds, for per-slot tooltips. */
  start: number
  typical: number | null
}

const median = (xs: number[]) => {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  return s.length % 2 ? s[s.length >> 1] : (s[(s.length >> 1) - 1] + s[s.length >> 1]) / 2
}

// The three carriers, under the names a hub's probes usually carry.
const CARRIERS = [/电信|telecom|\bct\b|chinanet/i, /联通|unicom|\bcu\b/i, /移动|mobile|\bcm\b|cmcc/i]

/** The probes to show: the operator's list by name, else the three carriers, else the first three. */
export function pickProbes(probes: Record<string, string>, wanted: string): [number, string][] {
  const all = Object.entries(probes).map(([id, name]) => [Number(id), name] as [number, string]).sort((a, b) => a[0] - b[0])
  const names = wanted.split(/[,，\n]/).map((s) => s.trim()).filter(Boolean)
  if (names.length) {
    return names.flatMap((n) => all.filter(([, name]) => name === n || name.includes(n)).slice(0, 1))
  }
  const carriers = CARRIERS.flatMap((re) => all.filter(([, name]) => re.test(name)).slice(0, 1))
  return (carriers.length ? carriers : all).slice(0, 3)
}

/** The chosen probes' lines over `hours`, ending now, in SLOTS blocks. */
export function probeLines(data: PingData | null | undefined, wanted: string, hours: number): ProbeLine[] {
  if (!data?.probes || !data.ping) return []
  const end = Date.now() / 1000
  const span = hours * 3600
  const start = end - span
  return pickProbes(data.probes, wanted).map(([id, name]) => {
    const rows = data.ping!.filter((p) => p.task_id === id).sort((a, b) => a.ts - b.ts)
    const buckets: (number | null)[][] = Array.from({ length: SLOTS }, () => [])
    for (const r of rows) {
      const i = Math.floor(((r.ts - start) / span) * SLOTS)
      if (i >= 0 && i < SLOTS) buckets[i].push(r.latency)
    }
    const slots = buckets.map((b) => {
      if (!b.length) return undefined
      const answered = b.filter((v): v is number => v !== null)
      return answered.length ? median(answered) : null
    })
    const answered = rows.map((r) => r.latency).filter((v): v is number => v !== null)
    const last = rows[rows.length - 1]
    return {
      id,
      name,
      latest: last ? last.latency : undefined,
      loss: data.loss?.[id] ?? 0,
      slots,
      start,
      typical: median(answered),
    }
  })
}

// A block's colour and depth (lib/latency.ts), as classes: literal, for
// Tailwind to find, and the faint end still clear of the empty track's grey.
const TONES = {
  ok: ["bg-online/60", "bg-online/85", "bg-online"],
  warn: ["bg-warn/60", "bg-warn/85", "bg-warn"],
  hot: ["bg-hot/65", "bg-hot/85", "bg-hot"],
  timeout: ["bg-hot", "bg-hot", "bg-hot"],
  none: ["bg-foreground/10", "bg-foreground/10", "bg-foreground/10"],
} as const

function shade(v: number | null | undefined, typical: number | null): string {
  const { tone, depth } = blockTier(v, typical)
  return TONES[tone][depth]
}

function latencyTone(v: number | null | undefined): string {
  if (v === undefined) return "text-muted-foreground"
  if (v === null || v >= SLOW_MS) return "text-hot"
  if (v >= MID_MS) return "text-warn"
  return "[color:color-mix(in_srgb,var(--online)_80%,var(--foreground))]"
}

function lossTone(loss: number): string {
  if (loss >= 10) return "text-hot"
  if (loss >= 3) return "text-warn"
  return "text-muted-foreground"
}

const ms = (v: number | null | undefined) => (v === undefined ? "—" : v === null ? "超时" : v < 1 ? "<1 ms" : `${Math.round(v)} ms`)

function hhmm(sec: number): string {
  const d = new Date(sec * 1000)
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
}

/** A probe's row: name, strip, latest, loss. */
function ProbeRow({ line, hours }: { line: ProbeLine; hours: number }) {
  const step = (hours * 3600) / SLOTS
  const summary = `最近 ${hours} 小时 · 常态 ${line.typical === null ? "—" : ms(line.typical)}${line.loss > 0 ? ` · 丢包 ${line.loss.toFixed(1)} %` : ""}\n绿 <${MID_MS} ms · 黄 ${MID_MS}–${SLOW_MS} ms · 红 ≥${SLOW_MS} ms / 超时\n颜色越深，比这条线平时越慢`
  return (
    <div className="grid grid-cols-[4.25rem_minmax(0,1fr)_4.75rem] items-center gap-2 text-xs">
      <span className="truncate text-muted-foreground transition-colors group-hover/ping:text-foreground" data-tip={`${line.name} · ${summary}`}>{line.name}</span>
      {/* No hint of its own, and no gaps to fall into: each slot wraps the 1 px
          hairline after it as padding around the painted bar, so all 30 bars
          keep identical width and corners while a pointer sweeping across goes
          slot to slot with zero long-summary flashes in between. */}
      <span
        className="-mr-px flex h-2.5 min-w-0"
        role="img"
        aria-label={`${line.name} 最近 ${hours} 小时延迟，绿顺畅、黄偏高、红较慢或超时，颜色越深比平时越慢`}
      >
        {line.slots.map((v, i) => (
          <span
            key={i}
            className="h-full min-w-0 flex-1 pr-px"
            data-tip={`${hhmm(line.start + i * step)} · ${v === undefined ? "无数据" : ms(v)}`}
          >
            <span className={cn("block h-full w-full rounded-[1px]", shade(v, line.typical))} />
          </span>
        ))}
      </span>
      <span className={cn("tnum text-right whitespace-nowrap", latencyTone(line.latest))} data-tip={summary}>
        {ms(line.latest)}
        {line.loss >= 1 && <span className={cn("ml-1 text-[10px]", lossTone(line.loss))}>{Math.round(line.loss)}%</span>}
      </span>
    </div>
  )
}

export type OpenNode = (id: string, tab?: "resources" | "latency") => void

/**
 * The card's latency block: draws from the shared ping store, nothing for a
 * node without probes, and keeps its height while it loads so the card does
 * not grow under the reader. Clicking opens the latency tab.
 */
export const CardPing = memo(function CardPing({ id, onOpen }: { id: string; onOpen?: OpenNode }) {
  const { show, probes, hours } = useContext(PingConfig)
  const box = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(false)
  useEffect(() => {
    if (!show || !box.current) return
    const io = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { rootMargin: "200px" })
    io.observe(box.current)
    return () => io.disconnect()
  }, [show])
  const entry = useNodePing(id, hours, show && near)
  if (!show) return null
  const lines = probeLines(entry?.data, probes, hours)
  // Answered with no probes at all: nothing to show, and no space kept.
  if (entry && !entry.failed && lines.length === 0) return <div ref={box} />
  const clickable = !!onOpen && lines.length > 0
  return (
    <div ref={box} className="mt-3 border-t pt-2">
      <div
        role={clickable ? "button" : undefined}
        tabIndex={clickable ? 0 : undefined}
        aria-label={clickable ? "查看网络延迟图表" : undefined}
        onClick={clickable ? (e) => { e.stopPropagation(); onOpen(id, "latency") } : undefined}
        onKeyDown={clickable ? (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault()
            e.stopPropagation()
            onOpen(id, "latency")
          }
        } : undefined}
        className={cn(
          "space-y-1.5 rounded-md pt-1",
          clickable && "group/ping -mx-1.5 -mb-1 cursor-pointer px-1.5 pb-1 transition-colors outline-none hover:bg-secondary/50 focus-visible:ring-[3px] focus-visible:ring-ring/50",
        )}
      >
        {lines.length
          ? lines.map((l) => <ProbeRow key={l.id} line={l} hours={hours} />)
          : [0, 1, 2].map((i) => (
              <div key={i} className="grid grid-cols-[4.25rem_minmax(0,1fr)_4.75rem] items-center gap-2" aria-hidden>
                <span className="h-2.5 rounded bg-muted" />
                <span className="h-2.5 rounded bg-muted/60" />
                <span className="h-2.5 rounded bg-muted" />
              </div>
            ))}
      </div>
    </div>
  )
})

/**
 * A table row's latency cell: the chosen probes' latest round trips on one
 * line, their names beneath. Asks once the row nears the screen.
 */
export const PingCell = memo(function PingCell({ id, onOpen }: { id: string; onOpen?: OpenNode }) {
  const { show, probes, hours } = useContext(PingConfig)
  const box = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(false)
  useEffect(() => {
    if (!show || !box.current) return
    const io = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { rootMargin: "200px" })
    io.observe(box.current)
    return () => io.disconnect()
  }, [show])
  const entry = useNodePing(id, hours, show && near)
  const lines = probeLines(entry?.data, probes, hours)
  const clickable = !!onOpen && lines.length > 0
  const cellTip = lines.length
    ? `${lines.map((l) => `${l.name} ${ms(l.latest)}${l.loss >= 1 ? ` · 丢包 ${l.loss.toFixed(1)} %` : ""}`).join("\n")}${clickable ? "\n点击查看延迟图表" : ""}`
    : undefined
  return (
    <div
      ref={box}
      role={clickable ? "button" : undefined}
      tabIndex={clickable ? 0 : undefined}
      aria-label={clickable ? "查看网络延迟图表" : undefined}
      data-tip={cellTip}
      onClick={clickable ? (e) => { e.stopPropagation(); onOpen(id, "latency") } : undefined}
      onKeyDown={clickable ? (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault()
          e.stopPropagation()
          onOpen(id, "latency")
        }
      } : undefined}
      className={cn(
        "tnum min-w-0 text-xs",
        clickable && "group/ping -mx-1.5 cursor-pointer rounded-md px-1.5 py-1 transition-colors outline-none hover:bg-secondary focus-visible:ring-[3px] focus-visible:ring-ring/50",
      )}
    >
      {!show ? null : lines.length ? (
        <>
          <div className="truncate">
            {lines.map((l, i) => (
              <span key={l.id} className={latencyTone(l.latest)}>
                {i > 0 && <span className="text-muted-foreground"> · </span>}
                {l.latest === undefined ? "—" : l.latest === null ? "超时" : l.latest < 1 ? "<1" : Math.round(l.latest)}
              </span>
            ))}
            {lines.some((l) => typeof l.latest === "number") && <span className="text-muted-foreground"> ms</span>}
          </div>
          <div className="mt-0.5 truncate text-[11px] text-muted-foreground transition-colors group-hover/ping:text-foreground">{lines.map((l) => l.name).join(" · ")}</div>
        </>
      ) : (
        <span className="text-muted-foreground">{entry ? "—" : "…"}</span>
      )}
    </div>
  )
})

/** Colored inline summary of probe lines, optionally clickable to jump to the latency tab. */
export function PingSummaryLines({ lines, onClick }: { lines: ProbeLine[]; onClick?: () => void }) {
  if (!lines.length) return null
  const content = lines.map((l, i) => (
    <span key={l.id}>
      {i > 0 && <span className="text-muted-foreground"> · </span>}
      <span className="whitespace-nowrap">
        <span className="text-muted-foreground">{l.name} </span>
        <span className={latencyTone(l.latest)}>{ms(l.latest)}</span>
      </span>
    </span>
  ))
  if (!onClick) return <span>{content}</span>
  return (
    <button
      type="button"
      onClick={onClick}
      data-tip="查看网络延迟图表"
      className="cursor-pointer rounded-sm text-right outline-none hover:underline hover:decoration-border hover:underline-offset-4 focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      {content}
    </button>
  )
}

import { lazy, Suspense, useEffect, useRef, useState } from "react"
import { InIcon, OutIcon } from "@/components/icons"

import { daysLeft, deployed } from "@/components/NodeCard"
import { Regions } from "@/components/Regions"
import type { HeroStyle } from "@/components/ThemeMenu"
import { throughput, type Node } from "@/lib/api"
import { monthly, remaining, sum, type Rates } from "@/lib/cost"
import { bytes, money, pct, rate } from "@/lib/format"
import { cn } from "@/lib/utils"

type InkMapComponent = typeof import("@/components/InkMap").InkMap
let mapReady: InkMapComponent | null = null
let mapRequest: Promise<{ default: InkMapComponent }> | null = null
const loadInkMap = () =>
  (mapRequest ??= import("@/components/InkMap").then((m) => {
    mapReady = m.InkMap
    return { default: m.InkMap }
  }))
const LazyInkMap = lazy(loadInkMap)

export function preloadInkMap() {
  void loadInkMap()
}

type PineStatusComponent = typeof import("@/components/PineStatus").PineStatus
let pineReady: PineStatusComponent | null = null
let pineRequest: Promise<{ default: PineStatusComponent }> | null = null
const loadPineStatus = () =>
  (pineRequest ??= import("@/components/PineStatus").then((m) => {
    pineReady = m.PineStatus
    return { default: m.PineStatus }
  }))
const LazyPineStatus = lazy(loadPineStatus)

export function preloadPineStatus() {
  void loadPineStatus()
}

/**
 * A figure that rolls to each new value over about half a second, easing out,
 * rather than jumping every two seconds. Only this span redraws while it rolls;
 * with reduced motion it jumps.
 */
const STILL = matchMedia("(prefers-reduced-motion: reduce)")
function useRoll(target: number, ms = 550): number {
  const [shown, setShown] = useState(target)
  const now = useRef(target)
  const still = STILL.matches || document.hidden
  useEffect(() => {
    if (still) {
      now.current = target
      return
    }
    const from = now.current
    const start = performance.now()
    let frame = 0
    const step = (t: number) => {
      if (document.hidden) {
        now.current = target
        setShown(target)
        return
      }
      const k = Math.min(1, (t - start) / ms)
      const value = from + (target - from) * (1 - (1 - k) ** 3)
      now.current = value
      setShown(value)
      if (k < 1) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [target, ms, still])
  return still ? target : shown
}

function RollingFigure({ value, format, className }: { value: number; format: (n: number) => string; className?: string }) {
  return <Figure text={format(useRoll(value))} className={className} />
}

function Figure({ text, className }: { text: string; className?: string }) {
  const at = text.lastIndexOf(" ")
  return (
    <span className={cn("tnum whitespace-nowrap", className)}>
      {at < 0 ? text : text.slice(0, at)}
      {at >= 0 && <span className="ml-1 text-[0.5em] font-normal text-muted-foreground">{text.slice(at + 1)}</span>}
    </span>
  )
}

/** One figure of the row beneath: a label, the figure, and a quieter line under it. */
function Stat({ label, children, foot, wide = false, row = false }: { label: string; children: React.ReactNode; foot?: React.ReactNode; wide?: boolean; row?: boolean }) {
  return (
    <div className={cn("min-w-0 sm:min-w-[8.25rem] sm:border-l sm:pl-5 sm:first:border-l-0 sm:first:pl-0", wide ? "col-span-2 sm:flex-[1.5]" : row ? "col-span-2 sm:flex-1" : "sm:flex-1")}>
      <dt className="font-serif-ink text-xs tracking-wider text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-lg/tight font-medium sm:mt-1.5">{children}</dd>
      {foot && <dd className="tnum mt-1 truncate text-xs text-muted-foreground">{foot}</dd>}
    </div>
  )
}

/** An amount in the operator's counting currency, the other one beneath it. */
function inOrder({ cny, usd, primary }: { cny: number; usd: number; primary: "CNY" | "USD" }) {
  const [first, second] = primary === "CNY" ? [money(cny, "CNY"), money(usd, "USD")] : [money(usd, "USD"), money(cny, "CNY")]
  return { first, second }
}

/**
 * Classical right-side vertical calligraphy inscription (画卷题跋) + cinnabar
 * seal mark sitting quietly in the open sky between the left ledger and the
 * right ink bamboo grove.
 */
function ScrollInscription({ text }: { text: string }) {
  const clean = text.trim()
  if (!clean) return <div className="hidden lg:block" aria-hidden />
  const lines = clean
    .split(/[·、，,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 3)

  return (
    <div
      className="pointer-events-none hidden select-none items-start justify-start pt-3 pl-6 lg:flex xl:pl-12"
      aria-hidden
    >
      <div data-ink-dim="" className="flex flex-row-reverse items-start gap-3">
        {lines.map((line, idx) => (
          <div key={`${idx}-${line}`} className={cn("flex flex-col items-center gap-2.5", idx > 0 && "mt-5")}>
            <p className="ink-vertical font-serif-ink text-[15px] leading-none tracking-[0.34em] text-foreground/60 xl:text-[16px]">
              {line}
            </p>
            {idx === lines.length - 1 && (
              <span className="ink-seal opacity-85">竹</span>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}

/**
 * The overview ledger on the left half of the handscroll: online status plaque,
 * live throughput figures, core traffic/cost/expiry stats, and compact country
 * filter chips beneath.
 */
function Overview({ nodes, scope, region, onRegion, showRegions, cost, rates, primary, onOpen }: {
  nodes: Node[]
  scope: Node[]
  region: string | null
  onRegion: (code: string | null) => void
  showRegions: boolean
  cost: boolean
  rates: Rates
  primary: "CNY" | "USD"
  onOpen?: (id: string) => void
}) {
  const online = nodes.filter((n) => n.online)
  const offline = nodes.filter((n) => !n.online && deployed(n))
  const add = (pick: (n: Node) => number) => nodes.reduce((total, n) => total + pick(n), 0)
  // CFSM 不提供当日流量：缺失时显示"—"，不编数字。
  const dayTotal = (pick: (n: Node) => number | undefined): number | null => {
    let total = 0
    let any = false
    for (const n of nodes) {
      const v = pick(n)
      if (v !== undefined) {
        any = true
        total += v
      }
    }
    return any ? total : null
  }
  const dayRx = dayTotal((n) => n.day_rx)
  const dayTx = dayTotal((n) => n.day_tx)
  const history = throughput(nodes.map((n) => n.id))
  const now = history.at(-1) ?? { rx: 0, tx: 0 }
  const busiest = online.reduce<Node | null>(
    (top, n) => (n.metrics && (!top || n.metrics.cpu > top.metrics!.cpu) ? n : top),
    null,
  )

  const spend = sum(nodes.flatMap((n) => {
    const amount = monthly(n)
    return amount === null ? [] : [{ amount, currency: n.currency }]
  }), rates)
  const left = sum(nodes.flatMap((n) => {
    const amount = remaining(n, daysLeft(n))
    return amount === null ? [] : [{ amount, currency: n.currency }]
  }), rates)
  const next = nodes
    .flatMap((n) => {
      const days = daysLeft(n)
      return days === null ? [] : [{ node: n, days }]
    })
    .sort((a, b) => a.days - b.days)[0]

  const spent = inOrder({ cny: spend.cny, usd: spend.usd, primary })
  const kept = inOrder({ cny: left.cny, usd: left.usd, primary })
  const usd = rates.cny.USD

  return (
    <div data-ink-dim="" className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2 text-sm text-muted-foreground sm:flex-nowrap">
        <span className="inline-flex h-7 shrink-0 items-center gap-2 rounded-[5px] border bg-card/88 px-2.5 shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--background)_60%,transparent)] backdrop-blur-[2px]">
          <span
            className={cn(
              "size-2 rounded-full",
              offline.length ? "bg-hot ring-3 ring-hot/20" : "bg-online ring-3 ring-online/20",
            )}
          />
          <span className="text-[13px]">
            <span className="tnum font-medium text-foreground">{online.length}</span>
            <span className="tnum"> / {nodes.length}</span>
            <span className="font-serif-ink ml-1 tracking-wide">台在线</span>
            {offline.length > 0 && (
              <>
                <span className="mx-1.5 opacity-40">·</span>
                <span className="tnum font-medium text-hot">{offline.length}</span>
                <span className="font-serif-ink ml-0.5 text-hot">台离线</span>
              </>
            )}
          </span>
        </span>
        {busiest?.metrics && (
          <>
            <span className="hidden h-3.5 w-px bg-border sm:inline-block" aria-hidden />
            <span className="flex min-w-0 max-w-full items-baseline gap-1.5 text-[13px]">
              <span className="font-serif-ink shrink-0 tracking-wide">峰值</span>
              {onOpen ? (
                <button
                  type="button"
                  onClick={() => onOpen(busiest.id)}
                  className="min-w-0 max-w-[16rem] cursor-pointer truncate text-foreground underline-offset-4 hover:underline"
                  data-tip={`查看 ${busiest.name} 详情`}
                >
                  {busiest.name}
                </button>
              ) : (
                <span className="min-w-0 max-w-[16rem] truncate text-foreground">{busiest.name}</span>
              )}
              <span className={cn("tnum shrink-0", busiest.metrics.cpu >= 90 && "text-hot")}>{pct(busiest.metrics.cpu.toFixed(1))}</span>
            </span>
          </>
        )}
      </div>

      <div className="mt-6 flex flex-wrap items-end gap-x-9 gap-y-4 sm:mt-7 sm:gap-x-10">
        {[
          { label: "实时下行", value: now.rx, Icon: InIcon, tone: "text-rx", bar: "bg-rx" },
          { label: "实时上行", value: now.tx, Icon: OutIcon, tone: "text-tx", bar: "bg-tx" },
        ].map(({ label, value, Icon, tone, bar }, idx) => (
          <div key={label} className={cn(idx > 0 && "sm:border-l sm:border-border/80 sm:pl-10")}>
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className={cn("h-3 w-[2px] rounded-full opacity-80", bar)} aria-hidden />
              <Icon className={cn("size-3.5", tone)} />
              <span className="font-serif-ink tracking-wider">{label}</span>
            </div>
            <RollingFigure value={value} format={rate} className="mt-2 block text-3xl/none font-normal tracking-tight sm:text-[3rem]/none" />
          </div>
        ))}
      </div>

      {/* Ink-brush fading hairline separating live speeds from fleet ledger stats */}
      <hr className="ink-divider mt-6 sm:mt-7" />

      <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-4 sm:mt-6 sm:flex sm:flex-wrap sm:gap-y-6 lg:max-xl:grid lg:max-xl:grid-cols-2 lg:max-xl:gap-x-8 [&>*]:lg:max-xl:col-span-1 [&>*]:lg:max-xl:border-l-0 [&>*]:lg:max-xl:pl-0">
        <Stat wide label="今日流量" foot={`累计 ↓${bytes(add((n) => n.total_rx))} ↑${bytes(add((n) => n.total_tx))}`}>
          <span className="tnum whitespace-nowrap">↓ {dayRx === null ? "—" : bytes(dayRx)}</span>
          <span className="tnum ml-3 whitespace-nowrap text-muted-foreground">↑ {dayTx === null ? "—" : bytes(dayTx)}</span>
        </Stat>
        {cost && (
          <Stat label="月均支出" foot={spend.count ? spent.second : "还没有填写价格"}>
            <span className="tnum">{spend.count ? spent.first : "—"}</span>
          </Stat>
        )}
        {cost && (
          <Stat label="剩余价值" foot={left.count ? kept.second : "没有可折算的"}>
            <span className="tnum">{left.count ? kept.first : "—"}</span>
          </Stat>
        )}
        <Stat
          row
          label="最近到期"
          foot={
            next ? (
              <span className={next.days < 0 ? "text-hot" : next.days <= 7 ? "text-warn" : undefined}>
                {next.days < 0 ? `已过期 ${-next.days} 天` : next.days === 0 ? "今天到期" : `${next.days} 天后`}
              </span>
            ) : "都没有到期日"
          }
        >
          {next && onOpen ? (
            <button
              type="button"
              onClick={() => onOpen(next.node.id)}
              className="block max-w-full cursor-pointer truncate text-left underline-offset-4 hover:underline"
              data-tip={`查看 ${next.node.name} 详情`}
            >
              {next.node.name}
            </button>
          ) : (
            <span className="block truncate" data-tip={next?.node.name} data-tip-overflow="">{next ? next.node.name : "—"}</span>
          )}
        </Stat>
      </dl>

      {cost && (spend.count > 0 || left.count > 0) && (
        <p className="tnum mt-4 text-[11px] text-muted-foreground">
          汇率 1 USD = ¥{(usd ?? 0).toFixed(4)} · {rates.live ? `${rates.date.slice(5)} 更新` : "参考值，未取到当日汇率"}
          {[...new Set([...spend.missing, ...left.missing])].length > 0 &&
            ` · ${[...new Set([...spend.missing, ...left.missing])].join("、")} 无汇率，未计入`}
        </p>
      )}

      {showRegions && <Regions nodes={scope} selected={region} onPick={onRegion} className="mt-5" />}
    </div>
  )
}

/**
 * Three-friend (岁寒三友) hero:
 *   - "scroll" (竹 · 墨竹手卷): telemetry ledger + country chips on the left,
 *     open ink-wash bamboo painting + optional vertical inscription on the right.
 *   - "map" (梅 · 红梅舆图): telemetry ledger on the left, borderless flat
 *     world ink map on the right where cinnabar seals filter by region.
 *   - "pine" (松 · 苍松态势): telemetry ledger + country chips on the left,
 *     borderless Xuan-paper fleet resource gauges, three-carrier weather &
 *     top busiest nodes on the right.
 */
export function Hero({ nodes, scope, region, onRegion, onOpen, summary, regions, heroStyle, inscription, cost, rates, primary }: {
  nodes: Node[]
  scope: Node[]
  region: string | null
  onRegion: (code: string | null) => void
  onOpen?: (id: string) => void
  summary: boolean
  regions: boolean
  heroStyle: HeroStyle
  inscription: string
  cost: boolean
  rates: Rates
  primary: "CNY" | "USD"
}) {
  const hasCountries = scope.some((n) => n.country)
  // In map mode, the map itself replaces the country chip strip.
  const showRegions = heroStyle !== "map" && regions && hasCountries
  const MapComp = mapReady ?? LazyInkMap
  const PineComp = pineReady ?? LazyPineStatus
  const rightFallback = (
    <div className="flex flex-col items-center lg:items-end" aria-hidden>
      <div className="aspect-[1.92/1] w-full max-w-[39rem]" />
      <div className="mt-1.5 h-5" />
    </div>
  )
  const right = heroStyle === "map" ? (
    <Suspense fallback={rightFallback}>
      <MapComp nodes={scope} selected={region} onPick={onRegion} />
    </Suspense>
  ) : heroStyle === "pine" ? (
    <Suspense fallback={rightFallback}>
      <PineComp nodes={nodes} onOpen={onOpen} />
    </Suspense>
  ) : (
    <ScrollInscription text={inscription} />
  )

  if (!summary && !showRegions && heroStyle === "scroll") {
    return (
      <section className="relative mx-auto flex w-full max-w-[1320px] justify-end px-4 pt-4 pb-10 sm:px-6 sm:pb-14">
        {right}
      </section>
    )
  }
  return (
    <section
      className={cn(
        "relative mx-auto grid w-full max-w-[1320px] items-start gap-x-8 gap-y-6 px-4 pt-4 pb-8 sm:px-6 sm:pb-12 lg:grid-cols-[minmax(0,1.02fr)_minmax(26rem,0.98fr)] lg:pt-6 lg:pb-12 lg:max-xl:min-h-[31rem] xl:min-h-[26.25rem] xl:gap-x-10",
      )}
    >
      {summary ? (
        <Overview
          nodes={nodes}
          scope={scope}
          region={region}
          onRegion={onRegion}
          showRegions={showRegions}
          cost={cost}
          rates={rates}
          primary={primary}
          onOpen={onOpen}
        />
      ) : showRegions ? (
        <div data-ink-dim="" className="pt-2">
          <Regions nodes={scope} selected={region} onPick={onRegion} />
        </div>
      ) : (
        <div aria-hidden />
      )}
      {right}
    </section>
  )
}

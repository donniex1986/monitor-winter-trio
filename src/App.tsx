import { lazy, startTransition, Suspense, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { flushSync } from "react-dom"
import { DetailSkeleton, NodeHeadSkeleton } from "@/components/DetailSkeleton"
import { EmptyState } from "@/components/EmptyState"
import { BackIcon, DoorIcon, SearchIcon } from "@/components/icons"
import { HeroStyleToggle, ThemeMenu, type HeroStyle, type ThemeChoice } from "@/components/ThemeMenu"

import { Hero, preloadInkMap, preloadPineStatus } from "@/components/Hero"
import { NodeHead } from "@/components/NodeCard"
import { NodeList } from "@/components/NodeList"
import { SceneStage } from "@/components/SceneStage"
import { ThemeSettings } from "@/components/ThemeSettings"
import { TipLayer } from "@/components/Tip"
import { TurnstileGate } from "@/components/TurnstileGate"
import { Card } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { recordSiteSnapshot } from "@/lib/admin"
import { useNodes } from "@/lib/api"
import { preloadBamboo, syncScene } from "@/lib/bamboo"
import { cachedConfig, configFromSite, DEFAULTS, type Config } from "@/lib/config"
import { isSortKey, narrow, NO_FILTERS, type Filters } from "@/lib/filter"
import { applyPalette, transitionPalette } from "@/lib/palette"
import { useRates } from "@/lib/rates"
import { hush } from "@/lib/still"
import { PingConfig, usePingRanks } from "@/components/CardPing"
import { cn } from "@/lib/utils"

const DEFAULT_ICON =
  'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><g fill="%238a8a8a"><rect x="2" y="9" width="3" height="5" rx="1"/><rect x="6.5" y="5" width="3" height="9" rx="1"/><rect x="11" y="2" width="3" height="12" rx="1"/></g></svg>'

const ICON_LINK = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
// 主题自带的图标在 /assets/ 下（CFSM 第三方主题只反代 index.html 与 assets/）。
const INITIAL_ICON = ICON_LINK?.getAttribute("href") ?? "/assets/favicon.svg"
const HAS_SITE_ICON = INITIAL_ICON !== "/assets/favicon.svg"

function syncFavicon(href: string) {
  if (!HAS_SITE_ICON && ICON_LINK && ICON_LINK.getAttribute("href") !== href) ICON_LINK.href = href
}

function syncTitle(nodeName: string | undefined, siteName: string | undefined) {
  document.title = [nodeName, siteName || "Monitor"].filter(Boolean).join(" · ")
}

// Split out because the list page draws no chart: the node page and its charts
// are fetched immediately after the list paints.
// One request, shared by the idle prefetch, a hover and the page itself. Once it
// has arrived the component is used directly: `lazy` alone would suspend on its
// first render anyway, and React then holds the fallback up for a few hundred
// milliseconds even though the code is already here.
type DetailComponent = typeof import("@/components/NodeDetail").NodeDetail
let detailReady: DetailComponent | null = null
let detailRequest: Promise<{ default: DetailComponent }> | null = null
const loadDetail = () =>
  (detailRequest ??= import("@/components/NodeDetail").then((m) => {
    detailReady = m.NodeDetail
    return { default: m.NodeDetail }
  }))
const LazyDetail = lazy(loadDetail)
const prefetchDetail = () => {
  void loadDetail()
}

// Storage can be switched off for the site, and then even reading it throws.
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
    // The choice then lasts until the page is closed.
  }
}

// `/#/server/:id` 是哈希路由：CFSM 的主题只接管 /#/ 与 /#/server/:id，
// 后台在 /admin#/admin。哈希路由刷新不丢页、可分享，后退离开详情页。
type DetailTab = "resources" | "latency"

/**
 * Scrolls a node page down to its charts, for a visit meant for them -- from a
 * card's latency strip, or a link with `?tab=latency` -- where they would start
 * in the lower half of the screen or below it: on a phone, a whole screen of
 * facts above them. The page renders in stages, so the charts may not be there
 * yet; it then waits for them, a second and a half at most, and glides there
 * rather than jumping. False if they never came.
 */
function revealCharts(smooth: boolean) {
  const area = document.getElementById("node-charts")
  if (!area) return false
  const top = area.getBoundingClientRect().top
  if (top > innerHeight * 0.45) area.scrollIntoView({ block: "start", behavior: smooth ? "smooth" : "instant" })
  return true
}
function revealChartsSoon() {
  const until = performance.now() + 1500
  const look = () => {
    if (!revealCharts(true) && performance.now() < until) requestAnimationFrame(look)
  }
  requestAnimationFrame(look)
}

function useNodeRoute() {
  const read = (navigated = false): { id: string | null; tab: DetailTab; navigated: boolean } => {
    const hash = location.hash.replace(/^#/, "")
    const [path, query] = hash.split("?")
    const match = path.match(/^\/server\/(.+)$/)
    const id = match ? decodeURIComponent(match[1]) : null
    const tab: DetailTab = id !== null && new URLSearchParams(query ?? "").get("tab") === "latency" ? "latency" : "resources"
    return { id, tab, navigated }
  }
  const [route, setRoute] = useState(() => read(false))
  const current = useRef(route)
  // Where the list was scrolled to when a node was opened, and which node it
  // was, so that coming back returns to the same card, focus and all.
  const listScroll = useRef(0)
  const opened = useRef<string | null>(null)
  // Where to scroll and what to focus once the new page is on screen: applied
  // in the commit that shows it, so neither page is ever seen at the other's
  // scroll position.
  const arrive = useRef<{ top: number; focus: string | null | "title"; charts?: boolean } | null>(null)
  useEffect(() => {
    const sync = () => {
      const next = read(true)
      if (next.id === current.current.id && next.tab === current.current.tab) return
      current.current = next
      swapPage(() => setRoute(next))
    }
    addEventListener("popstate", sync)
    addEventListener("hashchange", sync)
    return () => {
      removeEventListener("popstate", sync)
      removeEventListener("hashchange", sync)
    }
  }, [])
  useLayoutEffect(() => {
    const next = arrive.current
    if (next) {
      arrive.current = null
      scrollTo(0, next.top)
      if (next.charts && !revealCharts(false)) revealChartsSoon()
      // Keyboard and screen-reader visitors land on the node's name, or back on
      // the card they opened, rather than at the top of the document.
      // Sent down to the charts, onto their latency tab instead, where the page now is.
      const target =
        next.focus === "title"
          ? (next.charts && document.getElementById("node-tab-latency")) || document.querySelector<HTMLElement>("h1")
          : next.focus === null
            ? null
            : document.querySelector<HTMLElement>(`[data-node="${next.focus}"]`)
      if (target) {
        // Guard against `content-visibility: auto` intrinsic-height drift when
        // returning to a card far down the list.
        if (next.focus !== "title" && next.focus !== null) {
          const r = target.getBoundingClientRect()
          if (r.bottom < 0 || r.top > innerHeight) target.scrollIntoView({ block: "center", behavior: "instant" })
        }
        if (target.tagName === "H1" && !target.hasAttribute("tabindex")) target.tabIndex = -1
        target.focus({ preventScroll: true })
      }
    }
    // Synchronously size, measure and paint the active ink-wash scene at the new
    // layout height BEFORE the view transition captures the incoming snapshot.
    syncScene()
    if (landed) {
      const done = landed
      landed = null
      queueMicrotask(done)
    }
  }, [route.id])
  // Stable, so the list and its cards can skip re-rendering.
  const go = useCallback((next: string | null, tab: DetailTab = "resources") => {
    const from = current.current.id
    const hash = next === null ? "#/" : tab === "latency" ? `#/server/${encodeURIComponent(next)}?tab=latency` : `#/server/${encodeURIComponent(next)}`
    if (next !== null && from === null) {
      listScroll.current = scrollY
      opened.current = next
    }
    if (location.hash !== hash) history.pushState({}, "", hash)
    const back = next === null && from !== null
    arrive.current = {
      top: back ? listScroll.current : 0,
      focus: next === null ? (back ? opened.current : null) : "title",
      charts: next !== null && tab === "latency",
    }
    const target = { id: next, tab: next === null ? ("resources" as const) : tab, navigated: true }
    current.current = target
    swapPage(() => setRoute(target))
  }, [])
  const setTab = useCallback((tab: DetailTab) => {
    const id = current.current.id
    if (id === null || current.current.tab === tab) return
    const hash = tab === "latency" ? `#/server/${encodeURIComponent(id)}?tab=latency` : `#/server/${encodeURIComponent(id)}`
    if (location.hash !== hash) history.replaceState({}, "", hash)
    const next = { id, tab, navigated: current.current.navigated }
    current.current = next
    setRoute(next)
  }, [])
  // Opened from a link to a node's latency, at the top of the page: down to the
  // charts once they are drawn. A reload further down keeps its place.
  useEffect(() => {
    const opening = current.current
    if (opening.id !== null && opening.tab === "latency" && scrollY === 0) revealChartsSoon()
  }, [])
  return [route.id, route.tab, route.navigated, go, setTab] as const
}

/**
 * Moving between the list and a node page. Where the browser has view
 * transitions, the page in view is held as a picture while the next one
 * renders, then the new page dissolves cleanly over it (`.route-swap`,
 * index.css): opacity only, on the compositor. Elsewhere, and with reduced
 * motion, in a React transition, so the page in view stays until the next
 * can render, with no fallback flashing in between.
 */
const MOTION = matchMedia("(prefers-reduced-motion: reduce)")
let routeSwapSeq = 0
function swapPage(change: () => void) {
  if (typeof document.startViewTransition !== "function" || MOTION.matches || document.hidden) {
    startTransition(change)
    return
  }
  hush(280)
  const seq = ++routeSwapSeq
  const root = document.documentElement
  root.classList.add("route-swap")
  // The picture of the page in view stays up while React renders the next one
  // in a transition, in slices that leave the main thread free. The route
  // commit resolves the wait (`landed`, in useNodeRoute) after scrolling and
  // synchronously repainting the header scene canvas; a second at most.
  const swap = document.startViewTransition(
    () =>
      new Promise<void>((resolve) => {
        landed = resolve
        startTransition(change)
        setTimeout(resolve, 1000)
      }),
  )
  void swap.finished
    .finally(() => {
      if (routeSwapSeq === seq) root.classList.remove("route-swap")
    })
    .catch(() => {})
}
let landed: (() => void) | null = null

const DARK_MEDIA = matchMedia("(prefers-color-scheme: dark)")

/**
 * The visitor's own choice; failing that the operator's `color_mode`; failing
 * that the system's. Only the toggle writes the choice down: persisting the
 * system's answer on load would pin it. The panel at `/admin/` shares this key
 * on one origin, so it holds to the same rule.
 *
 * `mode` is null until the panel's settings arrive. Until then the mode this
 * browser saw last time stands in for it, which is also what public/boot.js
 * paints the first frame with.
 */
function useTheme(mode: Config["color_mode"] | null) {
  const [saved, setSaved] = useState(() => stored("theme"))
  const [remembered] = useState(() => stored("winter-trio:mode"))
  const system = useSyncExternalStore(
    (notify) => {
      DARK_MEDIA.addEventListener("change", notify)
      return () => DARK_MEDIA.removeEventListener("change", notify)
    },
    () => DARK_MEDIA.matches,
  )
  const site = mode ?? remembered
  const dark = saved ? saved === "dark" : site === "dark" || (site !== "light" && system)

  // A change from anywhere but the toggle -- the system's, the operator's --
  // switches at once. The toggle's own change has already been applied, inside
  // its transition, by the time this runs.
  useEffect(() => applyPalette(dark), [dark])
  useEffect(() => {
    if (mode) store("winter-trio:mode", mode)
  }, [mode])

  // Light, dark, or nothing written down: then the operator's default, and
  // failing that the system's, which the page follows live.
  const choice: ThemeChoice = saved === "light" || saved === "dark" ? saved : "auto"
  return [
    dark,
    choice,
    (next: ThemeChoice, at: { x: number; y: number }) => {
      const value = next === "auto" ? null : next
      if (value) store("theme", value)
      else {
        try {
          localStorage.removeItem("theme")
        } catch {
          // Then the choice lasts until the page is closed.
        }
      }
      const nextDark = value ? value === "dark" : site === "dark" || (site !== "light" && system)
      if (nextDark === dark) return setSaved(value)
      transitionPalette(nextDark, at, () => flushSync(() => setSaved(value)))
    },
  ] as const
}

/**
 * The palette toggle, holding the palette state itself: a change re-renders this
 * button and nothing else, so the frame the view transition waits on stays short.
 */
function ThemeSwitch({ mode }: { mode: Config["color_mode"] | null }) {
  const [, choice, pick] = useTheme(mode)
  return <ThemeMenu choice={choice} onPick={pick} />
}

export default function App() {
  const { nodes, error, closed, needsTurnstile, site, reboot, isAdmin } = useNodes()
  const [config, setConfig] = useState<Config | null>(cachedConfig)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const settings = config ?? DEFAULTS
  // The latency block's settings, for the cards and the node page (CardPing.tsx).
  const ping = useMemo(
    () => ({ show: settings.show_ping, probes: settings.ping_probes, hours: Number(settings.ping_hours) || 1 }),
    [settings.show_ping, settings.ping_probes, settings.ping_hours],
  )
  const [pickedHero, setPickedHero] = useState(() => stored("winter-trio:hero"))
  const heroStyle: HeroStyle =
    pickedHero === "scroll" || pickedHero === "map" || pickedHero === "pine" ? pickedHero : settings.hero_style
  const toggleHeroStyle = () => {
    const next: HeroStyle = heroStyle === "scroll" ? "map" : heroStyle === "map" ? "pine" : "scroll"
    store("winter-trio:hero", next)
    setPickedHero(next)
  }
  const showBamboo = config?.bamboo !== false
  const iconHref = HAS_SITE_ICON ? INITIAL_ICON : showBamboo ? INITIAL_ICON : DEFAULT_ICON
  useEffect(() => syncFavicon(iconHref), [iconHref])
  const rates = useRates(settings.live_rates)
  const [open, detailTab, navigated, go, setDetailTab] = useNodeRoute()
  // What the list is narrowed to, held here so it survives a visit to a node's
  // page. The order is the visitor's preference and outlives the tab.
  const [filters, setFilters] = useState<Filters>(() => {
    const sort = stored("winter-trio:sort")
    return { ...NO_FILTERS, sort: isSortKey(sort) ? sort : "default" }
  })
  useEffect(() => store("winter-trio:sort", filters.sort), [filters.sort])
  // Cards or a table: the visitor's own preference.
  const [layout, setLayout] = useState<"cards" | "table">(() => (stored("winter-trio:view") === "table" ? "table" : "cards"))
  useEffect(() => store("winter-trio:view", layout), [layout])

  const headRef = useRef<HTMLDivElement>(null)

  // 站点配置一到就用它更新主题配置（/api/config.theme_options）。
  useEffect(() => {
    if (site) {
      recordSiteSnapshot(site)
      // oxlint-disable-next-line react/set-state-in-effect
      setConfig(configFromSite(site))
    }
  }, [site])

  // The status page is closed to anonymous callers: send the visitor to the panel to sign in.
  useEffect(() => {
    if (closed) location.href = "/admin#/admin"
  }, [closed])

  useEffect(() => {
    // Once the page is up: the node page and the hero engines.
    const runIdle = () => {
      void loadDetail()
      preloadBamboo()
      preloadInkMap()
      preloadPineStatus()
    }
    if (typeof requestIdleCallback === "function") {
      const id = requestIdleCallback(runIdle, { timeout: 1500 })
      return () => cancelIdleCallback(id)
    }
    const timer = setTimeout(runIdle, 600)
    return () => clearTimeout(timer)
  }, [])

  const sorted = useMemo(() => [...(nodes ?? [])].sort((a, b) => a.sort - b.sort || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)), [nodes])
  const selected = sorted.find((n) => n.id === open)
  const effectiveSort = filters.sort === "ping" && !settings.show_ping ? "default" : filters.sort
  const pingIds = useMemo(() => sorted.filter((n) => n.cpu_cores > 0 || n.mem_total > 0).map((n) => n.id), [sorted])
  const pingRanks = usePingRanks(pingIds, effectiveSort === "ping" && open === null, ping)
  // The search box answers each key at once; the list it narrows follows a beat
  // behind when there is a lot to redraw.
  const query = useDeferredValue(filters.query)
  const view = useMemo(
    () => narrow(sorted, { ...filters, sort: effectiveSort, query }, pingRanks),
    [sorted, filters, effectiveSort, query, pingRanks],
  )
  // The overview sums what the group, the country and the status leave, not
  // what the search box has found: typing a name does not empty the figures.
  const overview = useMemo(
    () => (query ? narrow(sorted, { ...filters, sort: effectiveSort, query: "" }, pingRanks).shown : view.shown),
    [sorted, filters, effectiveSort, query, pingRanks, view.shown],
  )
  const pickRegion = useCallback((region: string | null) => setFilters((f) => ({ ...f, region })), [])
  // A tab or a country that has emptied is let go of, so a later one of the
  // same name does not take the page over.
  useEffect(() => {
    if (nodes && (view.group !== filters.group || view.region !== filters.region)) {
      // oxlint-disable-next-line react/set-state-in-effect
      setFilters({ ...filters, group: view.group, region: view.region })
    }
  }, [nodes, view.group, view.region, filters])

  useEffect(() => syncTitle(selected?.name, site?.site_title), [selected?.name, site?.site_title])

  // CFSM 只保留 7 天历史；匿名访客超过 24 小时的会 401，所以只给登录者开 7 天范围。
  const historyDays = site && (site.authorization || isAdmin) ? 7 : 1

  if (!site || !config) return (
    <div className="relative isolate min-h-svh">
      <div className="relative grid min-h-svh place-items-center p-6 text-sm text-muted-foreground">
        {error ? <EmptyState alert title="状态页加载失败" action={{ label: "重试", onClick: reboot }}>{error}</EmptyState> : <span data-ink-dim="">加载中…</span>}
      </div>
    </div>
  )

  // Turnstile 未通过：先验证再读数据。
  if (needsTurnstile) {
    return (
      <div className="relative isolate min-h-svh">
        <div className="relative grid min-h-svh place-items-center p-6">
          <TurnstileGate siteKey={site.turnstile_site_key} onVerified={reboot} />
        </div>
      </div>
    )
  }

  // The status page is closed and nobody is signed in: redirect to the panel.
  if (!site.is_public && !site.authorization) return null

  const primary = settings.primary_currency
  const Detail = detailReady ?? LazyDetail
  const notice = settings.notice.trim()

  return (
    <PingConfig value={ping}>
    <div className="flex min-h-svh flex-col">
      <TipLayer />
      {/* For the keyboard: past the header, overview and hero panels, straight
          to the nodes. Out of sight until focused, then shown at the top left
          over everything. */}
      {open === null && (
        <a
          href="#nodes"
          onClick={(e) => {
            // Focus, not only the scroll a fragment gives: the next Tab then
            // carries on from the list rather than from the top.
            e.preventDefault()
            const list = document.getElementById("nodes")
            list?.focus({ preventScroll: true })
            list?.scrollIntoView({ block: "start" })
          }}
          className="sr-only rounded-full border bg-popover px-4 py-2 text-sm shadow-sm outline-none focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          跳到节点列表
        </a>
      )}
      {/* The head of the page, with the active ink-wash painting behind it. */}
      <div ref={headRef} className="scene-band relative isolate">
        <SceneStage
          hostRef={headRef}
          shown={showBamboo}
          kind={heroStyle === "map" ? "landscape" : heroStyle === "pine" ? "pine" : "bamboo"}
          density={config.bamboo_density}
        />
        <header className="relative z-20 mx-auto flex w-full max-w-[1320px] items-center gap-1 px-4 py-4 sm:px-6">
          {/* The site name is the way back to the list, paired with a cinnabar seal icon. */}
          <button
            data-ink-dim=""
            className="mr-auto flex min-w-0 items-center gap-2.5 font-semibold transition-opacity hover:opacity-75"
            onClick={() => go(null)}
          >
            <img src={iconHref} alt="" className="size-5 shrink-0 rounded-[4px]" />
            <span className="font-serif-ink truncate text-[16px] tracking-wide">{site.site_title || "Monitor"}</span>
          </button>
          <div data-ink-dim="" className="flex shrink-0 items-center gap-1">
            <a
              href="/admin#/admin"
              className="inline-flex h-10 items-center gap-1.5 rounded-full px-3 text-sm whitespace-nowrap sm:h-8 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            >
              <DoorIcon className="size-4" />
              {isAdmin ? "后台" : "登录"}
            </a>
            <span className="mx-1 h-4 w-px bg-border" aria-hidden />
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              data-tip="主题设置"
              aria-label="主题设置"
              className="inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground sm:h-8 sm:w-8"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="size-4" aria-hidden>
                <circle cx="12" cy="12" r="3.2" />
                <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.55-1 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.01a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55h.01a1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.01a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.55 1Z" />
              </svg>
            </button>
            {open === null && <HeroStyleToggle style={heroStyle} onToggle={toggleHeroStyle} />}
            <ThemeSwitch mode={config?.color_mode ?? null} />
          </div>
        </header>

        {notice && (
          <div className="relative mx-auto w-full max-w-[1320px] px-4 sm:px-6">
            {/* The operator's words to every visitor, sealed with a cinnabar stamp. */}
            <Card className="items-start gap-3 bg-card/92 px-4 py-3 text-sm backdrop-blur-[2px]">
              <span className="ink-seal mt-0.5 shrink-0" aria-hidden>告</span>
              <p className="min-w-0 leading-relaxed break-words whitespace-pre-wrap">{notice}</p>
            </Card>
          </div>
        )}

        {open !== null ? (
          selected ? <NodeHead node={selected} onBack={() => go(null)} /> : !nodes ? <NodeHeadSkeleton /> : <div className="h-28" />
        ) : !nodes || !config ? (
          <div className="h-[22rem]" />
        ) : (
          <Hero
            nodes={overview}
            scope={view.inGroup}
            region={view.region}
            onRegion={pickRegion}
            onOpen={go}
            summary={settings.show_summary}
            regions={settings.show_regions}
            heroStyle={heroStyle}
            inscription={settings.inscription}
            cost={settings.show_price && settings.show_cost && sorted.some((n) => n.price > 0)}
            rates={rates}
            primary={primary}
          />
        )}
      </div>

      {/* `nodes`: where the skip link lands; focusable by script only. */}
      <main id="nodes" tabIndex={-1} className="mx-auto w-full max-w-[1320px] flex-1 scroll-mt-4 px-4 pb-10 outline-none sm:px-6">
        <div key={open === null ? "list" : "detail"} className={cn("space-y-5", navigated && "route-main-enter")}>
        {error && <p className="text-sm text-destructive">{error}</p>}

        {open !== null ? (
          !nodes ? (
            <Card className="flex-col bg-card p-4 sm:p-6">
              <DetailSkeleton />
            </Card>
          ) : selected ? (
            <Card className="flex-col bg-card p-4 sm:p-6">
              <Suspense fallback={<DetailSkeleton />}>
                <Detail
                  node={selected}
                  historyDays={historyDays}
                  price={settings.show_price}
                  rates={rates}
                  primary={primary}
                  tab={detailTab}
                  onTab={setDetailTab}
                />
              </Suspense>
            </Card>
          ) : (
            <div className="py-10">
              <EmptyState icon={SearchIcon} title="找不到这个节点" action={{ label: "返回全部节点", onClick: () => go(null), icon: BackIcon }}>
                它可能已被删除，或没有设为公开。
              </EmptyState>
            </div>
          )
        ) : !nodes || !config ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-72" />
            ))}
          </div>
        ) : (
          <NodeList
            nodes={sorted}
            groups={view.groups}
            ungrouped={view.ungrouped}
            group={view.group}
            shown={view.shown}
            counts={view.counts}
            filters={filters}
            seal={heroStyle === "map" ? "梅" : heroStyle === "pine" ? "松" : "竹"}
            onFilters={setFilters}
            onOpen={go}
            onPrefetch={prefetchDetail}
            toolbar={settings.show_toolbar}
            price={settings.show_price}
            ping={settings.show_ping}
            rates={rates}
            primary={primary}
            view={layout}
            onView={setLayout}
          />
        )}
        </div>
      </main>

      <footer className="mx-auto w-full max-w-[1320px] px-4 pt-4 pb-10 text-center text-xs text-muted-foreground sm:px-6">
        {settings.footer.trim() && <p className="mb-1 break-words">{settings.footer.trim()}</p>}
        <p>
          <a
            className="font-serif-ink tracking-wider transition-colors hover:text-foreground"
            href="https://github.com/52Lxcloud/monitor-winter-trio"
            target="_blank"
            rel="noreferrer"
          >
            岁寒三友
          </a>
          <span className="mx-2 opacity-50" aria-hidden>·</span>
          <a
            className="transition-colors hover:text-foreground"
            href="https://github.com/huilang-me/CF-Server-Monitor/"
            target="_blank"
            rel="noreferrer"
          >
            Powered by CF-Server-Monitor
          </a>
        </p>
      </footer>

      {settingsOpen && (
        <ThemeSettings
          config={settings}
          isAdmin={isAdmin}
          onLocal={(next) => setConfig(next)}
          onSaved={(next) => setConfig(next)}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
    </PingConfig>
  )
}

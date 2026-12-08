import { memo, useMemo } from "react"

import { useFleetPingSummary } from "@/components/CardPing"
import { Flag, hasFlag } from "@/components/Flag"
import type { Node } from "@/lib/api"
import { bytes } from "@/lib/format"
import { MID_MS, SLOW_MS } from "@/lib/latency"
import { cn } from "@/lib/utils"

function usageTone(pctVal: number) {
  if (pctVal >= 88) return { stroke: "var(--hot)", text: "text-hot", bar: "bg-hot" }
  if (pctVal >= 72) return { stroke: "var(--warn)", text: "text-warn", bar: "bg-warn" }
  return { stroke: "var(--online)", text: "text-foreground", bar: "bg-online" }
}

/**
 * Minimal Xuan-paper 240° ink-wash arc gauge for a single fleet resource
 * dimension (CPU / Memory / Disk). Drawn straight on paper with no card box.
 */
function InkArcGauge({
  label,
  percent,
  foot,
}: {
  label: string
  percent: number | null
  foot: string
}) {
  const clamped = percent === null ? 0 : Math.max(0, Math.min(100, percent))
  const tone = usageTone(clamped)
  const r = 30
  const circ = 2 * Math.PI * r
  // 240° sweep out of 360°
  const arcLen = circ * (240 / 360)
  const filled = arcLen * (clamped / 100)

  return (
    <div className="flex min-w-0 flex-1 flex-col items-center px-2">
      <div className="relative flex size-[76px] items-center justify-center">
        <svg viewBox="0 0 76 76" className="size-full overflow-visible" aria-hidden>
          <g transform="rotate(150 38 38)">
            {/* Hairline Xuan-paper track */}
            <circle
              cx={38}
              cy={38}
              r={r}
              fill="none"
              stroke="var(--border)"
              strokeWidth={3.6}
              strokeDasharray={`${arcLen} ${circ}`}
              strokeLinecap="round"
            />
            {/* Active ink/pine-jade sweep */}
            {percent !== null && clamped > 0.3 && (
              <circle
                cx={38}
                cy={38}
                r={r}
                fill="none"
                stroke={tone.stroke}
                strokeWidth={4}
                strokeDasharray={`${filled} ${circ}`}
                strokeLinecap="round"
                className="transition-[stroke-dasharray,stroke] duration-500 ease-out"
              />
            )}
          </g>
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center pt-1">
          <span className={cn("tnum text-[17px] leading-none font-medium tracking-tight", tone.text)}>
            {percent === null ? "—" : `${Math.round(clamped)}`}
            {percent !== null && <span className="ml-0.5 text-[10px] font-normal text-muted-foreground">%</span>}
          </span>
        </div>
      </div>
      <div className="font-serif-ink -mt-1 text-xs tracking-wider text-foreground/90">{label}</div>
      <div className="tnum mt-0.5 max-w-full truncate text-[11px] text-muted-foreground">{foot}</div>
    </div>
  )
}

function pingDotClass(ms: number | null): string {
  if (ms === null || ms >= SLOW_MS) return "bg-hot"
  if (ms >= MID_MS) return "bg-warn"
  return "bg-online"
}

function pingTextClass(ms: number | null): string {
  if (ms === null || ms >= SLOW_MS) return "text-hot"
  if (ms >= MID_MS) return "text-warn"
  return "text-foreground"
}

function compactInt(n: number): string {
  if (n >= 10_000) return `${(n / 1000).toFixed(1)}k`
  return Math.round(n).toLocaleString("en-US")
}

/**
 * Borderless Xuan-paper fleet telemetry panel for the third 岁寒三友 form
 * (松 · 苍松态势):
 *  - Top: three 240° ink-wash arc gauges for fleet CPU / Memory / Disk
 *  - Middle: three-carrier median latency weather strip (reusing CardPing's
 *    shared cache, falling back gracefully to live TCP/UDP/process vitals)
 *  - Bottom: top 4 busiest online nodes with ink bars, clickable to open detail
 *  - Colophon: pixel-aligned with InkMap (`mt-1.5 h-5`) for 0px toggle jitter
 */
export const PineStatus = memo(function PineStatus({
  nodes,
  onOpen,
}: {
  nodes: Node[]
  onOpen?: (id: string) => void
}) {
  const { online, onlineIds, cpuAvg, totalCores, memPct, memUsed, memTotal, diskPct, diskUsed, diskTotal, tcpTotal, procsTotal, topBusy } = useMemo(() => {
    const up = nodes.filter((n) => n.online && n.metrics)
    const ids = up.map((n) => n.id)

    let cpuSum = 0
    let cores = 0
    let mUsed = 0
    let mTotal = 0
    let dUsed = 0
    let dTotal = 0
    let tcp = 0
    let procs = 0

    for (const n of up) {
      const m = n.metrics!
      cpuSum += m.cpu
      cores += n.cpu_cores || 0
      mUsed += m.mem_used
      mTotal += m.mem_total || n.mem_total
      dUsed += m.disk_used
      dTotal += m.disk_total || n.disk_total
      tcp += m.tcp
      procs += m.procs
    }

    const busy = up
      .map((n) => {
        const m = n.metrics!
        const memRatio = (m.mem_total || n.mem_total) > 0 ? (m.mem_used / (m.mem_total || n.mem_total)) * 100 : 0
        // Rank by a balanced blend favoring CPU spikes while surfacing high-memory nodes
        const score = m.cpu * 0.68 + memRatio * 0.32
        return { node: n, cpu: m.cpu, mem: memRatio, score }
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, 4)

    return {
      online: up,
      onlineIds: ids,
      cpuAvg: up.length ? cpuSum / up.length : null,
      totalCores: cores,
      memPct: mTotal > 0 ? (mUsed / mTotal) * 100 : null,
      memUsed: mUsed,
      memTotal: mTotal,
      diskPct: dTotal > 0 ? (dUsed / dTotal) * 100 : null,
      diskUsed: dUsed,
      diskTotal: dTotal,
      tcpTotal: tcp,
      procsTotal: procs,
      topBusy: busy,
    }
  }, [nodes])

  const carriers = useFleetPingSummary(onlineIds, onlineIds.length > 0)
  const onlineRate = nodes.length > 0 ? Math.round((nodes.filter((n) => n.online).length / nodes.length) * 100) : 0

  return (
    <div className="flex min-w-0 flex-col items-center lg:items-end">
      <div
        data-ink-dim=""
        className="flex w-full max-w-[39rem] flex-col justify-between gap-2.5 pt-0.5 lg:h-[20rem]"
      >
        {/* 1. Fleet resource waterlines: CPU · Memory · Disk */}
        <div className="flex items-start divide-x divide-border/75">
          <InkArcGauge
            label="集群 CPU"
            percent={cpuAvg}
            foot={totalCores > 0 ? `${totalCores} 核在线` : `${online.length} 台上报`}
          />
          <InkArcGauge
            label="集群内存"
            percent={memPct}
            foot={memTotal > 0 ? `${bytes(memUsed)} / ${bytes(memTotal)}` : "—"}
          />
          <InkArcGauge
            label="集群硬盘"
            percent={diskPct}
            foot={diskTotal > 0 ? `${bytes(diskUsed)} / ${bytes(diskTotal)}` : "—"}
          />
        </div>

        {/* 2. Three-carrier latency weather strip (or live fleet vitals fallback) */}
        <div>
          <hr className="ink-divider" />
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 px-1.5 py-2.5 text-xs">
            {carriers.length > 0 ? (
              <>
                <span className="font-serif-ink shrink-0 tracking-wider text-muted-foreground">三网晴雨</span>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  {carriers.map((c) => (
                    <span key={c.name} className="inline-flex items-center gap-1.5 whitespace-nowrap">
                      <span className={cn("size-1.5 rounded-full", pingDotClass(c.medianMs))} aria-hidden />
                      <span className="font-serif-ink text-muted-foreground">{c.name}</span>
                      <span className={cn("tnum font-medium", pingTextClass(c.medianMs))}>
                        {c.medianMs === null ? "超时" : `${Math.round(c.medianMs)} ms`}
                      </span>
                    </span>
                  ))}
                </div>
              </>
            ) : (
              <>
                <span className="font-serif-ink shrink-0 tracking-wider text-muted-foreground">运行脉象</span>
                <div className="tnum flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground">
                  <span>
                    在线率 <span className="font-medium text-foreground">{onlineRate}%</span>
                  </span>
                  <span>
                    TCP <span className="font-medium text-foreground">{compactInt(tcpTotal)}</span>
                  </span>
                  <span>
                    进程 <span className="font-medium text-foreground">{compactInt(procsTotal)}</span>
                  </span>
                </div>
              </>
            )}
          </div>
          <hr className="ink-divider" />
        </div>

        {/* 3. Top 4 busiest nodes — clickable ink-bar rows */}
        <div className="flex flex-1 flex-col justify-center">
          <div className="mb-1.5 flex items-center justify-between px-1.5 text-[11px] text-muted-foreground">
            <span className="font-serif-ink tracking-wider">负荷前沿</span>
            <span className="tnum opacity-80">CPU · 内存</span>
          </div>
          {topBusy.length > 0 ? (
            <ul className="space-y-1">
              {topBusy.map(({ node, cpu, mem }) => {
                const peak = Math.max(cpu, mem)
                const barCls = peak >= 88 ? "bg-hot" : peak >= 72 ? "bg-warn" : "bg-foreground/70"
                const cpuCls = cpu >= 88 ? "text-hot" : cpu >= 72 ? "text-warn" : "text-foreground"
                const rowBody = (
                  <>
                    <span className="flex w-[7.5rem] shrink-0 items-center gap-1.5 sm:w-[9.5rem]">
                      {node.country && hasFlag(node.country) ? (
                        <Flag code={node.country} className="h-2.5 w-3.5 shrink-0 rounded-[2px]" />
                      ) : (
                        <span className="size-1.5 shrink-0 rounded-full bg-online/80" aria-hidden />
                      )}
                      <span className="truncate text-xs text-foreground">{node.name}</span>
                    </span>
                    <span className="relative h-[4px] flex-1 overflow-hidden rounded-full bg-border/65" aria-hidden>
                      {/* Pale ink underlay for memory footprint */}
                      <span
                        className="absolute inset-y-0 left-0 rounded-full bg-foreground/22 transition-[width] duration-500 ease-out"
                        style={{ width: `${Math.max(4, Math.min(100, mem))}%` }}
                      />
                      {/* Deeper ink foreground for live CPU */}
                      <span
                        className={cn("relative block h-full rounded-full transition-[width] duration-500 ease-out", barCls)}
                        style={{ width: `${Math.max(4, Math.min(100, cpu))}%` }}
                      />
                    </span>
                    <span className="tnum flex w-[6.6rem] shrink-0 items-baseline justify-end gap-2 text-[11px]">
                      <span className={cn("font-medium", cpuCls)}>{cpu.toFixed(0)}%</span>
                      <span className="text-muted-foreground">/ {mem.toFixed(0)}%</span>
                    </span>
                  </>
                )
                return (
                  <li key={node.id}>
                    {onOpen ? (
                      <button
                        type="button"
                        onClick={() => onOpen(node.id)}
                        data-tip={`查看 ${node.name} 详情`}
                        className="flex h-7 w-full cursor-pointer items-center gap-3 rounded-[4px] px-1.5 text-left transition-colors hover:bg-secondary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                      >
                        {rowBody}
                      </button>
                    ) : (
                      <div className="flex h-7 w-full items-center gap-3 px-1.5">{rowBody}</div>
                    )}
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="font-serif-ink py-6 text-center text-xs tracking-wider text-muted-foreground">
              静候节点上报
            </p>
          )}
        </div>
      </div>

      {/* Quiet antique colophon aligned pixel-for-pixel with InkMap */}
      <div data-ink-dim="" className="mt-1.5 flex h-5 w-full max-w-[39rem] items-center justify-end gap-3 px-2 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span className="ink-seal text-[10px]" aria-hidden>松</span>
          <span className="font-serif-ink tracking-wider">苍松态势</span>
          <span className="tnum opacity-75">· {online.length} 台稳行</span>
        </span>
      </div>
    </div>
  )
})

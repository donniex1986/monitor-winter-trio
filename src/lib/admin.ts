// CFSM 没有 Monitor 那样的同页后台交接：后台在 /admin#/admin，是另一个
// SPA，主题只给一个普通链接。这里只留快照：站点配置与节点列表的
// sessionStorage 缓存，供刷新后立即挂载、以及从详情页返回时使用。

import type { SiteConfig } from "./cfsm.ts"
import type { Node } from "./api.ts"

const SITE_KEY = "winter-trio:site"
const NODES_KEY = "winter-trio:nodes"

let siteSnapshot: SiteConfig | null = null
let nodesSnapshot: Node[] | null = null

function readSession<T>(key: string): T | null {
  try {
    const raw = typeof sessionStorage !== "undefined" ? sessionStorage.getItem(key) : null
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

function writeSession(key: string, value: unknown) {
  try {
    if (typeof sessionStorage !== "undefined") sessionStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Storage may be disabled for the site.
  }
}

function removeSession(key: string) {
  try {
    if (typeof sessionStorage !== "undefined") sessionStorage.removeItem(key)
  } catch {
    // Ignore storage errors.
  }
}

/** Records the latest `/api/config` response so a reload mounts without waiting on it. */
export function recordSiteSnapshot(site: SiteConfig) {
  siteSnapshot = site
  writeSession(SITE_KEY, site)
}

/** Returns the in-memory or session-cached `/api/config` response, if any. */
export function readSiteSnapshot(): SiteConfig | null {
  return siteSnapshot ?? readSession<SiteConfig>(SITE_KEY)
}

export function clearSiteSnapshot() {
  siteSnapshot = null
  removeSession(SITE_KEY)
}

/** Records the latest node list for immediate return mounts. */
export function recordNodesSnapshot(nodes: Node[]) {
  nodesSnapshot = nodes
  writeSession(NODES_KEY, nodes)
}

/** Returns the in-memory or session-cached node list, if any. */
export function readNodesSnapshot<T>(): T[] | null {
  if (nodesSnapshot) return nodesSnapshot as unknown as T[]
  const cached = readSession<unknown>(NODES_KEY)
  return Array.isArray(cached) ? (cached as T[]) : null
}

/** Registers the root unmount callback from `src/main.tsx`. */
export function registerHomeUnmount(fn: () => void) {
  void fn
}

import manifest from "../../theme.json"
import { saveThemeOptions, type SiteConfig } from "@/lib/cfsm"

/** The settings declared in theme.json, as this theme reads them. */
export type Config = {
  notice: string
  show_summary: boolean
  show_regions: boolean
  show_toolbar: boolean
  color_mode: "auto" | "light" | "dark"
  footer: string
  show_price: boolean
  show_cost: boolean
  primary_currency: "CNY" | "USD"
  live_rates: boolean
  show_ping: boolean
  ping_probes: string
  ping_hours: "1" | "6" | "24"
  bamboo: boolean
  bamboo_density: "sparse" | "medium" | "lush"
  hero_style: "scroll" | "map" | "pine"
  inscription: string
}

type Field = {
  key: string
  type: string
  default: unknown
  options?: { value: string }[]
  min?: number
  max?: number
}

// Group headings (`type: "title"`) hold no value.
const fields = (manifest.config as unknown as Field[]).filter((f) => f.type !== "title")

/**
 * The panel's own check of a value against its declaration. A saved value may
 * date from an older version of this theme -- another type, an option since
 * removed, a number now out of range -- and one that no longer fits counts as
 * never saved.
 */
function fits(field: Field, value: unknown): boolean {
  switch (field.type) {
    case "boolean":
      return typeof value === "boolean"
    case "number":
      return typeof value === "number" && Number.isFinite(value)
        && value >= (field.min ?? -Infinity) && value <= (field.max ?? Infinity)
    case "select":
      return !!field.options?.some((option) => option.value === value)
    default:
      return typeof value === "string"
  }
}

const pick = (saved: Record<string, unknown>) =>
  Object.fromEntries(fields.map((f) => [f.key, fits(f, saved[f.key]) ? saved[f.key] : f.default])) as Config

/** What the page shows until the panel's answer arrives, and whenever it does not. */
export const DEFAULTS = pick({})

const CACHE_KEY = "winter-trio:config"

/** Last validated settings saved in this browser, for immediate mount across navigations. */
export function cachedConfig(): Config | null {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(CACHE_KEY) : null
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === "object" ? pick(parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function cacheConfig(cfg: Config) {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(CACHE_KEY, JSON.stringify(cfg))
  } catch {
    // Storage may be disabled for the site.
  }
}

/** 只存本浏览器，不发往服务器：访客本地调节用。 */
export function cacheLocalConfig(cfg: Config) {
  cacheConfig(cfg)
}

/**
 * The operator's settings over the defaults declared in theme.json. CFSM keeps
 * them in /api/config.theme_options; a missing or invalid one falls back to
 * the defaults (or the browser cache) rather than an error.
 */
export function configFromSite(site: SiteConfig | null): Config {
  const saved = site?.theme_options && typeof site.theme_options === "object" ? site.theme_options : {}
  const cfg = pick(saved)
  cacheConfig(cfg)
  return cfg
}

/**
 * Save this theme's settings as the site-wide default (POST /api/theme_options,
 * admin login required). The server merges them into the existing theme_options,
 * so other themes' keys are kept. Throws when not signed in.
 */
export async function saveConfig(patch: Partial<Config>): Promise<Config> {
  const cfg = pick({ ...cachedConfig(), ...patch } as Record<string, unknown>)
  await saveThemeOptions(cfg as unknown as Record<string, unknown>)
  cacheConfig(cfg)
  return cfg
}

/** Settings fields in declaration order, for the in-theme settings panel. */
export function configFields(): { key: string; type: string; label: string; help?: string; options?: { value: string; label?: string }[] }[] {
  return (manifest.config as unknown as { key?: string; type: string; label?: string; help?: string; options?: { value: string; label?: string }[] }[])
    .filter((f) => f.type !== "title" && f.key)
    .map((f) => ({ key: f.key!, type: f.type, label: f.label ?? f.key!, help: f.help, options: f.options }))
}

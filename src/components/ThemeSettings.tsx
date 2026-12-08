import { useState } from "react"

import { cacheLocalConfig, configFields, saveConfig, type Config } from "@/lib/config"
import { cn } from "@/lib/utils"

/**
 * 主题设置面板：访客改了只对自己生效（本浏览器 localStorage），管理员
 * 另外点"保存为全站默认"才会 POST /api/theme_options 写进面板。
 * 未登录时不显示保存按钮。
 */
export function ThemeSettings({ config, isAdmin, onLocal, onSaved, onClose }: {
  config: Config
  isAdmin: boolean
  onLocal: (next: Config) => void
  onSaved: (next: Config) => void
  onClose: () => void
}) {
  const [draft, setDraft] = useState<Config>(config)
  const [saving, setSaving] = useState(false)
  const [savedMsg, setSavedMsg] = useState("")
  const [saveError, setSaveError] = useState("")
  const fields = configFields()

  const applyLocal = (next: Config) => {
    setDraft(next)
    cacheLocalConfig(next)
    onLocal(next)
  }

  const saveDefault = async () => {
    setSaving(true)
    setSaveError("")
    setSavedMsg("")
    try {
      const saved = await saveConfig(draft)
      setSavedMsg("已保存为全站默认")
      onSaved(saved)
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : "保存失败")
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 backdrop-blur-[2px]"
      onClick={onClose}
      role="presentation"
    >
      <div
        role="dialog"
        aria-label="主题设置"
        className="mt-10 w-full max-w-lg rounded-lg border bg-card p-5 shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-1 flex items-center justify-between">
          <h2 className="font-serif-ink text-base tracking-wider">主题设置 · 岁寒三友</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-secondary hover:text-foreground"
          >
            ✕
          </button>
        </div>
        <p className="mb-4 text-xs leading-relaxed text-muted-foreground">
          这里的改动只对当前浏览器生效。管理员登录后可以点"保存为全站默认"，写进面板的主题配置，所有访客都会看到。
          三网延迟条需要面板后台开启三网详情；色块时间选 6/24 小时时，条上只有最近 2 小时窗口加页面打开后累积的部分。
        </p>
        <div className="space-y-4">
          {fields.map((f) => {
            const value = draft[f.key as keyof Config]
            return (
              <div key={f.key} className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-sm">{f.label}</div>
                  {f.help && <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{f.help}</div>}
                </div>
                {f.type === "boolean" ? (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={value === true}
                    aria-label={f.label}
                    onClick={() => applyLocal({ ...draft, [f.key]: value !== true })}
                    className={cn(
                      "relative mt-0.5 h-5 w-9 shrink-0 cursor-pointer rounded-full transition-colors",
                      value === true ? "bg-marker" : "bg-muted ring-1 ring-border ring-inset",
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "absolute top-0.5 left-0.5 size-4 rounded-full shadow-sm transition-transform",
                        value === true ? "translate-x-4 bg-card" : "bg-muted-foreground/70",
                      )}
                    />
                  </button>
                ) : f.type === "select" ? (
                  <select
                    aria-label={f.label}
                    value={String(value)}
                    onChange={(e) => applyLocal({ ...draft, [f.key]: e.target.value })}
                    className="mt-0.5 h-8 shrink-0 cursor-pointer rounded-md border bg-background px-2 text-sm"
                  >
                    {f.options?.map((o) => (
                      <option key={o.value} value={o.value}>{o.label ?? o.value}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    aria-label={f.label}
                    value={String(value ?? "")}
                    onChange={(e) => applyLocal({ ...draft, [f.key]: e.target.value })}
                    className="mt-0.5 h-8 w-56 shrink-0 rounded-md border bg-background px-2 text-sm"
                  />
                )}
              </div>
            )
          })}
        </div>
        <div className="mt-5 flex items-center justify-between gap-3 border-t pt-4">
          <div className="min-w-0 text-xs">
            {savedMsg && <span className="text-online">{savedMsg}</span>}
            {saveError && <span className="text-destructive">{saveError}</span>}
            {!savedMsg && !saveError && (isAdmin ? <span className="text-muted-foreground">已登录管理员</span> : <span className="text-muted-foreground">未登录：改动仅本浏览器可见</span>)}
          </div>
          <div className="flex shrink-0 gap-2">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-9 cursor-pointer items-center rounded-md border px-3 text-sm hover:bg-secondary"
            >
              完成
            </button>
            {isAdmin && (
              <button
                type="button"
                onClick={saveDefault}
                disabled={saving}
                className="inline-flex h-9 cursor-pointer items-center rounded-md bg-marker px-3 text-sm text-white hover:opacity-90 disabled:opacity-50"
              >
                {saving ? "保存中…" : "保存为全站默认"}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

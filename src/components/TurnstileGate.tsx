import { useEffect, useRef, useState } from "react"

import { verifyTurnstile } from "@/lib/cfsm"

/**
 * Turnstile 验证门：站点开启 Turnstile 且访客还没通过验证时，先在这里
 * 过一次人机验证，再请求 /api/config 换取 turnstile_verified，随后重进页面。
 */
export function TurnstileGate({ siteKey, onVerified }: { siteKey: string; onVerified: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let alive = true
    if (!box.current) return
    box.current.innerHTML = ""
    verifyTurnstile(box.current, siteKey).then((ok) => {
      if (!alive) return
      if (ok) onVerified()
      else setFailed(true)
    })
    return () => {
      alive = false
    }
    // 失败重试时重新挂载渲染。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteKey, attempt])

  return (
    <div className="w-full max-w-md rounded-lg border bg-card p-6 text-center shadow-sm">
      <div className="font-serif-ink mb-1 text-base tracking-wider">请先完成验证</div>
      <p className="mb-4 text-sm text-muted-foreground">
        本站开启了人机验证，通过后才能查看节点状态。验证结果会在本浏览器保留一段时间。
      </p>
      <div ref={box} className="flex justify-center" />
      {failed && (
        <div className="mt-4">
          <p className="mb-3 text-sm text-destructive">验证未通过，请重试。</p>
          <button
            type="button"
            onClick={() => {
              setFailed(false)
              setAttempt((n) => n + 1)
            }}
            className="inline-flex h-9 cursor-pointer items-center rounded-md border px-3 text-sm hover:bg-secondary"
          >
            重新验证
          </button>
        </div>
      )}
    </div>
  )
}

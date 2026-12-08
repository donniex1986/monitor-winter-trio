// Loaded by `npm run demo` only, after scripts/dev-hub.js and before the theme:
// what the stand-in panel lacks for trying the theme out. Nothing here is in a
// build.
//
// The stand-in keeps the operator's settings in localStorage under
// `demo:config`, served back as /api/config.theme_options and written by
// POST /api/theme_options. Put the JSON there from the address:
//
//   ?theme=dark               the visitor's choice of palette (or light)
//   ?config={"notice":"…"}    the operator's settings
//   ?reset                    forget both, and the theme's own preferences
//
// And for a screenshot of a state that takes a click to reach, steps to run
// once the page is up, each `@` the milliseconds after load to run it at:
//
//   ?click=[title="切换配色"]@6000     click what a selector finds
//   ?click=text:网络延迟@4000           or the first control whose label has the text
//   ?type=input[type=search]=tokyo@4000
(() => {
  const q = new URLSearchParams(location.search)
  if (q.has("reset")) {
    for (const key of ["theme", "demo:config", "winter-trio:config", "winter-trio:mode", "winter-trio:hero", "winter-trio:sort", "winter-trio:view"]) {
      localStorage.removeItem(key)
    }
    try {
      sessionStorage.clear()
    } catch {}
  }
  if (q.has("theme")) localStorage.setItem("theme", q.get("theme"))
  if (q.has("config")) {
    localStorage.setItem("demo:config", q.get("config"))
    localStorage.removeItem("winter-trio:config")
  }

  const find = (what) =>
    what.startsWith("text:")
      ? [...document.querySelectorAll('button, a, select, [role="button"]')].find((el) =>
          el.textContent.includes(what.slice(5)),
        )
      : document.querySelector(what)
  const steps = (name) =>
    q.getAll(name).map((step) => {
      const at = step.lastIndexOf("@")
      return at < 0 ? [step, 3000] : [step.slice(0, at), Number(step.slice(at + 1))]
    })

  for (const [what, at] of steps("click")) setTimeout(() => find(what)?.click(), at)
  for (const [what, at] of steps("type")) {
    setTimeout(() => {
      const split = what.lastIndexOf("=")
      const field = find(what.slice(0, split))
      if (!field) return
      // Through the element's own setter, which is what React listens behind.
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value").set.call(field, what.slice(split + 1))
      field.dispatchEvent(new Event(field.tagName === "SELECT" ? "change" : "input", { bubbles: true }))
    }, at)
  }
})()

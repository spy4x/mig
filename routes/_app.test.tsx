// mig#44 — /embed's forced theme has to apply before first paint, with
// no flash of the wrong colour. Server-rendering the `dark` class and
// `data-forced-theme` attribute directly on <html> is what gets that: these
// tests render the real App layout with a fake `url` (same pattern as
// routes/embed/embed.test.tsx's fakePageProps) and check the rendered
// <html> tag and whether the client bootstrap script — which would
// otherwise read localStorage/prefers-color-scheme and overwrite the
// forced theme on the very first paint — is present.

import { assert, assertEquals, assertFalse } from "@std/assert"
import { renderToString } from "preact-render-to-string"
import type { ComponentProps } from "preact"
import type { PageProps } from "fresh"
import type { State } from "../lib/utils.ts"
import type { Config } from "../lib/types.ts"
import { parseWeeklyAvailability } from "../lib/availability.ts"
import { Header } from "../components/Header.tsx"
import App from "./_app.tsx"

const FAKE_CONFIG: Config = {
  hostName: "Jane Doe",
  hostEmail: "jane@example.com",
  hostTz: "Europe/Berlin",
  meetingUrl: "https://meet.example.com/room",
  publicUrl: "https://mig.example.com",
  weeklyAvailability: parseWeeklyAvailability("MON-FRI 09:00-17:00"),
  slotDurationMin: 30,
  minNoticeHours: 6,
  bookingHorizonDays: 14,
  blockedDates: new Set<string>(),
  rateLimitPer5Min: 1,
  theme: "auto",
  smtp: {
    host: "smtp.example.com",
    port: 587,
    user: "jane@example.com",
    pass: "not-a-real-secret",
    from: "Bookings <book@example.com>",
  },
  cancelSecret: "fake-cancel-secret-only-for-tests",
  port: 8080,
  dataPath: "/tmp/mig-app-test-unused.json",
  hideBranding: false,
  githubUrl: "https://github.com/spy4x/mig",
  version: "test",
}

// App's own props type — `ComponentProps<typeof App>`, derived
// straight from its signature rather than restated — pins `data` to
// `never` (it's the root layout, never a route with its own loader
// data). `Parameters<typeof App>` doesn't work here: Fresh's
// `AnyComponent` union includes a class-constructor variant that
// isn't a plain function signature, so `Parameters<>` rejects it;
// `ComponentProps` (from "preact") extracts a component's props
// either way. Only `state.config` and `url` are read by App — the
// rest are unused stand-ins so the call satisfies the type, same as
// routes/embed/embed.test.tsx's fakePageProps.
function fakeAppProps(
  path: string,
  theme: Config["theme"] = "auto",
): ComponentProps<typeof App> {
  const req = new Request(`http://localhost${path}`)
  const props: PageProps<never, State> = {
    data: undefined as never,
    state: { config: { ...FAKE_CONFIG, theme } } as unknown as State,
    config: {} as unknown as PageProps<never, State>["config"],
    url: new URL(req.url),
    req,
    params: {},
    info: {} as unknown as PageProps<never, State>["info"],
    isPartial: false,
    Component: (() => null) as unknown as PageProps<
      never,
      State
    >["Component"],
    error: null,
    route: null,
  }
  return props as unknown as ComponentProps<typeof App>
}

function htmlTag(html: string): string {
  const m = html.match(/<html\b[^>]*>/)
  if (!m) throw new Error("expected an <html> tag")
  return m[0]
}

Deno.test("App: /embed?theme=dark renders the dark class and data-forced-theme before any script runs", () => {
  const html = renderToString(<App {...fakeAppProps("/embed?theme=dark")} />)
  const tag = htmlTag(html)
  assert(/class="[^"]*\bdark\b[^"]*"/.test(tag), tag)
  assert(tag.includes('data-forced-theme="dark"'), tag)
  assertFalse(
    html.includes("mig-theme"),
    "forced theme must skip the client bootstrap script entirely",
  )
})

Deno.test("App: /embed?theme=light renders no dark class and data-forced-theme=light", () => {
  const html = renderToString(<App {...fakeAppProps("/embed?theme=light")} />)
  const tag = htmlTag(html)
  assertFalse(/class="[^"]*\bdark\b[^"]*"/.test(tag), tag)
  assert(tag.includes('data-forced-theme="light"'), tag)
  assertFalse(html.includes("mig-theme"))
})

Deno.test("App: /embed?theme=auto keeps today's behaviour — no forced class, bootstrap script present", () => {
  const html = renderToString(<App {...fakeAppProps("/embed?theme=auto")} />)
  const tag = htmlTag(html)
  assertFalse(/class="[^"]*\bdark\b[^"]*"/.test(tag), tag)
  assertFalse(tag.includes("data-forced-theme="), tag)
  assert(html.includes("mig-theme"))
})

Deno.test("App: /embed with no theme param at all behaves exactly like ?theme=auto", () => {
  const html = renderToString(<App {...fakeAppProps("/embed")} />)
  const tag = htmlTag(html)
  assertFalse(/class="[^"]*\bdark\b[^"]*"/.test(tag), tag)
  assertFalse(tag.includes("data-forced-theme="), tag)
  assert(html.includes("mig-theme"))
})

Deno.test("App: an invalid /embed?theme= value falls back to auto, never reflected unescaped", () => {
  const html = renderToString(
    <App
      {...fakeAppProps(
        "/embed?theme=%22%3E%3Cscript%3Ealert(1)%3C%2Fscript%3E",
      )}
    />,
  )
  const tag = htmlTag(html)
  assertFalse(/class="[^"]*\bdark\b[^"]*"/.test(tag), tag)
  assertFalse(tag.includes("data-forced-theme="), tag)
  assertFalse(html.toLowerCase().includes("<script>alert"))
})

Deno.test("App: ?theme=dark on the standalone site (not /embed) is ignored", () => {
  // The standalone site never advertises a `?theme=` param — this
  // guards against it silently starting to honour one meant only for
  // /embed.
  const html = renderToString(<App {...fakeAppProps("/?theme=dark")} />)
  const tag = htmlTag(html)
  assertFalse(/class="[^"]*\bdark\b[^"]*"/.test(tag), tag)
  assertFalse(tag.includes("data-forced-theme="), tag)
  assert(html.includes("mig-theme"))
})

Deno.test("App: /embed/confirmed?theme=dark also forces the theme (not just /embed's picker)", () => {
  const html = renderToString(
    <App {...fakeAppProps("/embed/confirmed?theme=dark")} />,
  )
  const tag = htmlTag(html)
  assert(/class="[^"]*\bdark\b[^"]*"/.test(tag), tag)
  assert(tag.includes('data-forced-theme="dark"'), tag)
})

// ─── mig#44 review: color-scheme, and never writing mig-theme ────────

Deno.test("App: a forced theme sets color-scheme on <html> to that one scheme (scrollbars, autofill)", () => {
  const darkTag = htmlTag(
    renderToString(<App {...fakeAppProps("/embed?theme=dark")} />),
  )
  assert(
    darkTag.includes("color-scheme: dark") ||
      darkTag.includes("color-scheme:dark"),
    darkTag,
  )
  assertFalse(darkTag.includes("color-scheme: light"), darkTag)

  const lightTag = htmlTag(
    renderToString(<App {...fakeAppProps("/embed?theme=light")} />),
  )
  assert(
    lightTag.includes("color-scheme: light") ||
      lightTag.includes("color-scheme:light"),
    lightTag,
  )
  assertFalse(lightTag.includes("color-scheme: dark"), lightTag)
})

Deno.test("App: theme=auto sets no color-scheme style on <html> (unchanged from before mig#44)", () => {
  const tag = htmlTag(
    renderToString(<App {...fakeAppProps("/embed?theme=auto")} />),
  )
  assertFalse(tag.includes("color-scheme"), tag)
})

Deno.test("App: a forced theme never renders a script that writes the mig-theme localStorage key", () => {
  // The standalone site and /embed share an origin and read/write the
  // same "mig-theme" key (lib/theme.ts's themeScript). An
  // explicit ?theme= must override what that key decides without ever
  // touching it — otherwise picking a theme in one embed would leak
  // into the standalone site's own stored preference, or a later
  // ?theme=auto load.
  for (const path of ["/embed?theme=dark", "/embed?theme=light"]) {
    const html = renderToString(<App {...fakeAppProps(path)} />)
    assertFalse(html.includes("mig-theme"), `${path}: ${html}`)
    assertFalse(html.includes("localStorage"), `${path}: ${html}`)
  }
})

Deno.test("App: theme=auto still renders the script that reads/writes mig-theme", () => {
  const html = renderToString(<App {...fakeAppProps("/embed?theme=auto")} />)
  assert(html.includes("mig-theme"))
  assert(html.includes("localStorage"))
})

// ─── mig#52: the owner's THEME setting ──────────────────────────────

Deno.test("App: THEME=dark makes /embed without ?theme= render dark before any script runs", () => {
  for (const path of ["/embed", "/embed?theme=auto", "/embed/confirmed"]) {
    const html = renderToString(<App {...fakeAppProps(path, "dark")} />)
    const tag = htmlTag(html)
    assert(/class="[^"]*\bdark\b[^"]*"/.test(tag), `${path}: ${tag}`)
    assert(tag.includes('data-forced-theme="dark"'), `${path}: ${tag}`)
    assertFalse(html.includes("mig-theme"), path)
  }
})

Deno.test("App: THEME=light makes /embed without ?theme= render light", () => {
  const tag = htmlTag(
    renderToString(<App {...fakeAppProps("/embed", "light")} />),
  )
  assertFalse(/class="[^"]*\bdark\b[^"]*"/.test(tag), tag)
  assert(tag.includes('data-forced-theme="light"'), tag)
})

Deno.test("App: an explicit /embed?theme= wins over THEME", () => {
  const tag = htmlTag(
    renderToString(<App {...fakeAppProps("/embed?theme=light", "dark")} />),
  )
  assertFalse(/class="[^"]*\bdark\b[^"]*"/.test(tag), tag)
  assert(tag.includes('data-forced-theme="light"'), tag)
})

Deno.test("App: THEME=dark on the standalone site is the bootstrap script's default, not forced", () => {
  // Forcing it server-side would override a visitor's stored
  // preference; the script applies THEME only when nothing is stored.
  const html = renderToString(<App {...fakeAppProps("/", "dark")} />)
  const tag = htmlTag(html)
  assertFalse(tag.includes("data-forced-theme="), tag)
  assert(html.includes('?s:"dark"'), "script default must be dark")
})

// /embed renders no ThemeToggle island, so only there does the inline
// script keep following a live OS theme change itself.
Deno.test("App: only /embed pages render a theme script that follows a live OS change", () => {
  for (const path of ["/embed", "/embed?theme=auto", "/embed/confirmed"]) {
    const html = renderToString(<App {...fakeAppProps(path)} />)
    assert(html.includes(`addEventListener("change"`), path)
  }
  for (const path of ["/", "/confirmed", "/cancel", "/embedded"]) {
    const html = renderToString(<App {...fakeAppProps(path)} />)
    assert(html.includes("mig-theme"), path)
    assertFalse(html.includes(`addEventListener("change"`), path)
  }
})

// ─── mig#125: dark mode without JavaScript ─────────────────────────

Deno.test("App: THEME=auto marks <html> so a dark system is dark without JavaScript", () => {
  for (
    const path of [
      "/",
      "/confirmed",
      "/cancel",
      "/nope",
      "/embed",
      "/embed?theme=auto",
    ]
  ) {
    const html = renderToString(<App {...fakeAppProps(path)} />)
    assert(htmlTag(html).includes("data-theme-auto"), path)
    // The canvas before the stylesheet arrives follows the marker too.
    assert(
      html.includes("html[data-theme-auto]{background:#080b10}"),
      `${path}: dark canvas under the marker`,
    )
  }
})

Deno.test("App: no marker when a theme is forced or THEME is light or dark", () => {
  const cases: [string, Config["theme"]][] = [
    ["/embed?theme=light", "auto"],
    ["/embed?theme=dark", "auto"],
    ["/", "light"],
    ["/", "dark"],
    ["/embed", "light"],
  ]
  for (const [path, theme] of cases) {
    const tag = htmlTag(renderToString(<App {...fakeAppProps(path, theme)} />))
    assertFalse(
      tag.includes("data-theme-auto"),
      `${path} THEME=${theme}: ${tag}`,
    )
  }
})

// ─── mig#148: THEME=light|dark without JavaScript ──────────────────

Deno.test("App: THEME=dark renders the standalone site dark before, or without, any script", () => {
  for (const path of ["/", "/confirmed", "/cancel"]) {
    const html = renderToString(<App {...fakeAppProps(path, "dark")} />)
    const tag = htmlTag(html)
    assert(/class="[^"]*\bdark\b[^"]*"/.test(tag), `${path}: ${tag}`)
    assert(tag.includes("color-scheme: dark"), `${path}: ${tag}`)
    // Not forced: the script still runs and repaints a stored choice.
    assert(html.includes("mig-theme"), `${path}: theme script`)
  }
})

Deno.test("App: THEME=light renders the standalone site light, with no dark class", () => {
  const tag = htmlTag(renderToString(<App {...fakeAppProps("/", "light")} />))
  assertFalse(/class="[^"]*\bdark\b[^"]*"/.test(tag), tag)
  assert(tag.includes("color-scheme: light"), tag)
})

Deno.test("App: the theme button's label names the theme the server paints", () => {
  const withHeader = (theme: Config["theme"]) => {
    const props = fakeAppProps("/", theme)
    return renderToString(
      <App {...props} Component={() => <Header defaultTheme={theme} />} />,
    )
  }
  const dark = withHeader("dark")
  assert(/class="[^"]*\bdark\b[^"]*"/.test(htmlTag(dark)), htmlTag(dark))
  assert(dark.includes('aria-label="Theme: dark"'), "dark label")
  const light = withHeader("light")
  assertFalse(/class="[^"]*\bdark\b[^"]*"/.test(htmlTag(light)), htmlTag(light))
  assert(light.includes('aria-label="Theme: light"'), "light label")
})

Deno.test("App: without JavaScript the theme button is hidden, since it cannot work", () => {
  const html = renderToString(
    <App
      {...fakeAppProps("/")}
      Component={() => <Header defaultTheme="auto" />}
    />,
  )
  const noscript = html.match(/<noscript>([\s\S]*?)<\/noscript>/)?.[1] ?? ""
  assert(
    noscript.includes(".mig-needs-js{visibility:hidden}"),
    `noscript hides the toggle: ${noscript}`,
  )
  assert(
    /<span class="[^"]*\bmig-needs-js\b[^"]*"><button\b[^>]*aria-label="Theme: /
      .test(html),
    "the toggle carries the class the noscript rule hides",
  )
})

Deno.test("styles: the dark focus ring is the same under the no-JavaScript marker on a dark system", async () => {
  const css = await Deno.readTextFile(
    new URL("../static/styles.css", import.meta.url),
  )
  const ring = /--color-primary-muted:\s*([^;]+);/
  const dark = css.match(/(?:^|\n)\.dark\s*\{([^}]*)\}/)?.[1].match(ring)?.[1]
  const marker = css.match(
    /@media \(prefers-color-scheme: dark\)\s*\{\s*\[data-theme-auto\]\s*\{([^}]*)\}/,
  )?.[1].match(ring)?.[1]
  assert(dark, "a .dark focus ring")
  assertEquals(marker, dark)
})

Deno.test("App: the focused skip link is centred, clear of the mark and the theme button", () => {
  const html = renderToString(<App {...fakeAppProps("/")} />)
  const link = html.match(/<a\b[^>]*href="#main"[^>]*>/)?.[0] ?? ""
  assert(link.includes("focus:left-1/2"), link)
  assert(link.includes("focus:-translate-x-1/2"), link)
})

// ─── mig#119: the house palettes ────────────────────────────────────

Deno.test("App: every page opts into the library's ink dark palette, forced or not", () => {
  // The ink palette applies to `.dark[data-theme="ink"]`, so the theme
  // script only has to toggle `.dark` for a dark visitor to get it.
  for (
    const [path, theme] of [
      ["/", "auto"],
      ["/embed?theme=dark", "auto"],
      ["/embed?theme=light", "auto"],
      ["/embed", "dark"],
    ] as const
  ) {
    const tag = htmlTag(renderToString(<App {...fakeAppProps(path, theme)} />))
    assert(tag.includes('data-theme="ink"'), `${path}: ${tag}`)
  }
})

Deno.test("App: the browser chrome colour is each palette's canvas", () => {
  const html = renderToString(<App {...fakeAppProps("/")} />)
  assert(
    html.includes(
      '<meta name="theme-color" content="#f3f4f6" media="(prefers-color-scheme: light)"',
    ),
    "light theme-color",
  )
  assert(
    html.includes(
      '<meta name="theme-color" content="#080b10" media="(prefers-color-scheme: dark)"',
    ),
    "dark theme-color",
  )
})

Deno.test("App: no font preload competes with the stylesheet for the first paint", () => {
  // mig#119 review: preloading Geist delayed the largest paint on `/`
  // under Lighthouse's mobile throttling; the metric-matched fallback
  // face carries the first paint instead.
  const html = renderToString(<App {...fakeAppProps("/")} />)
  assertFalse(/<link\b[^>]*rel="preload"[^>]*as="font"/.test(html), html)
})

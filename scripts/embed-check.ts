// Drives a local build of /embed in Chromium, inside an iframe on a
// parent page, and checks the behaviour mig#85 promises:
//
//   - with JavaScript, choosing a day and a time changes the view
//     without a page load, the address stays under /embed with its
//     `tz` and `theme`, and the frame posts a new `mig:height` after
//     each step;
//   - with JavaScript, each pick or "Change" moves focus to the heading
//     of the step now showing (mig#125);
//   - with JavaScript, the form still books and lands on
//     /embed/confirmed;
//   - with JavaScript, Change on the day clears a failed slot load, and
//     Change on the time reloads the day's times after Back (mig#186);
//   - without JavaScript, the same flow books end to end through
//     plain links and a form post.
//
//   deno task build && deno task embed:check
//
// Same setup as scripts/screenshots.ts: placeholder configuration, a
// throwaway data file, the in-process SMTP sink from local-app.ts, and
// Playwright pinned here instead of in deno.json (see that script's
// header for why it is imported through a variable). It needs
// Playwright 1.63.0's Chromium in ~/.cache/ms-playwright; AGENTS.md
// has the install command. CI runs it in the `embed-check` step, on the
// Playwright image that carries that Chromium.

import { freePort, startSmtpSink, waitForHealth } from "./local-app.ts"
import { pickableDate } from "./pickable-date.ts"

const PLAYWRIGHT = "npm:playwright@1.63.0"
const ROOT = new URL("../", import.meta.url)
const VISITOR_TZ = "America/New_York"

// ─── Minimal Playwright types ───────────────────────────────────────

interface Locator {
  click(opts?: { force?: boolean }): Promise<void>
  fill(value: string): Promise<void>
  first(): Locator
  count(): Promise<number>
  nth(index: number): Locator
  getAttribute(name: string): Promise<string | null>
  waitFor(opts?: { state?: string; timeout?: number }): Promise<void>
}

interface Frame {
  url(): string
  locator(selector: string): Locator
  evaluate(fn: string): Promise<unknown>
  waitForURL(url: RegExp, opts?: { timeout?: number }): Promise<void>
  waitForFunction(
    fn: string,
    arg?: unknown,
    opts?: { timeout?: number },
  ): Promise<unknown>
}

interface Route {
  fulfill(opts: { status: number; body?: string }): Promise<void>
  continue(): Promise<void>
}

interface Page extends Frame {
  goto(url: string, opts?: { waitUntil?: string }): Promise<unknown>
  route(url: string, handler: (route: Route) => Promise<void>): Promise<void>
  setContent(html: string): Promise<void>
  frames(): Frame[]
}

interface BrowserContext {
  newPage(): Promise<Page>
  close(): Promise<void>
}

interface Browser {
  newContext(opts: Record<string, unknown>): Promise<BrowserContext>
  close(): Promise<void>
}

interface Playwright {
  chromium: { launch(opts: { args: string[] }): Promise<Browser> }
}

// ─── Checks ─────────────────────────────────────────────────────────

function check(ok: boolean, what: string): void {
  if (!ok) throw new Error(`FAILED: ${what}`)
  console.log(`ok - ${what}`)
}

const DATE_CELL =
  `section[aria-labelledby="step-date"] [data-calendar-date][aria-label$=" — 16 available"]`
const SLOT =
  `section[aria-labelledby="step-time"] :is(button, a):not([aria-disabled="true"])`
const FORM = `form[aria-label="Booking details"]`

/**
 * Whether the element with `id` gets focus within 5 seconds. The page moves focus after it
 * renders the step, so reading `document.activeElement` at once races it on a busy machine.
 */
async function focuses(frame: Frame, id: string): Promise<boolean> {
  try {
    await frame.waitForFunction(
      `document.activeElement?.id === ${JSON.stringify(id)}`,
      undefined,
      { timeout: 5_000 },
    )
    return true
  } catch {
    return false
  }
}

/** The first fully bookable weekday after today, this month or next. */
function pickDate(frame: Frame): Promise<string> {
  return pickableDate(frame, { scope: `section[aria-labelledby="step-date"]` })
}

/** `force` skips Playwright's wait for the element to stop moving,
 *  which never finishes in a context with JavaScript disabled. */
async function fillForm(
  frame: Frame,
  name: string,
  email: string,
  force = false,
) {
  await frame.locator(`${FORM} input[name="name"]`).fill(name)
  await frame.locator(`${FORM} input[name="email"]`).fill(email)
  await frame.locator(`${FORM} button[type="submit"]`).click({ force })
}

/** Whether the page body is drawn dark: the lightness of its
 *  background, whatever colour syntax the browser reports, under 0.3. */
const PAINTS_DARK = `(() => {
  const c = document.createElement("canvas").getContext("2d")
  c.fillStyle = getComputedStyle(document.body).backgroundColor
  c.fillRect(0, 0, 1, 1)
  const [r, g, b] = c.getImageData(0, 0, 1, 1).data
  return (r + g + b) / 3 / 255 < 0.3
})()`

/** Whether the email field's border is the theme's danger colour. */
const EMAIL_BORDER_IS_DANGER = `(() => {
  const probe = document.createElement("div")
  probe.style.color = "var(--color-danger)"
  document.body.append(probe)
  const danger = getComputedStyle(probe).color
  probe.remove()
  const email = document.querySelector('${FORM} input[name="email"]')
  return email !== null && getComputedStyle(email).borderTopColor === danger
})()`

/** The parent page: frames /embed and sizes it from `mig:height`,
 *  keeping every reported height in `window.heights`. */
function parentPage(src: string): string {
  return `<!doctype html><body style="margin:0">
<iframe id="mig" src="${src}" style="width:560px;height:200px;border:0"></iframe>
<script>
window.heights = [];
addEventListener("message", (e) => {
  if (e.data && e.data.type === "mig:height") {
    window.heights.push(e.data.height);
    document.getElementById("mig").style.height = e.data.height + "px";
  }
});
</script></body>`
}

async function withJavaScript(browser: Browser, local: string, smtp: {
  mails: unknown[]
}) {
  const ctx = await browser.newContext({
    timezoneId: VISITOR_TZ,
    locale: "en-US",
    colorScheme: "light",
    viewport: { width: 800, height: 900 },
  })
  try {
    const page = await ctx.newPage()
    await page.setContent(parentPage(`${local}/embed?theme=dark`))
    const frameOf = () => {
      const f = page.frames().find((f) => f.url().includes("/embed"))
      if (!f) throw new Error("the /embed frame is missing")
      return f
    }
    // The tz redirect (lib/guest-tz-script.ts) replaces the first load.
    await page.waitForFunction(`document.querySelector("iframe") !== null`)
    const frame = frameOf()
    await frame.waitForURL(/[?&]tz=/, { timeout: 15_000 })
    const date = await pickDate(frame)
    // Hydrated: the calendar's days are buttons, not links.
    await frame.locator(
      `section[aria-labelledby="step-date"] button[data-calendar-date="${date}"]`,
    )
      .waitFor({ timeout: 15_000 })
    // A page load would drop this marker.
    await frame.evaluate(`window.__migNoReload = true`)
    const heights = async () =>
      (await page.evaluate(`window.heights`)) as number[]
    const settle = () => new Promise((r) => setTimeout(r, 400))
    await settle()
    const h0 = (await heights()).at(-1)

    await frame.locator(`button[data-calendar-date="${date}"]`).click()
    await frame.locator(SLOT).first().waitFor({ timeout: 15_000 })
    await settle()
    check(
      await frame.evaluate(`window.__migNoReload === true`) === true,
      "choosing a day changes the view without a page load",
    )
    const u1 = new URL(frame.url())
    check(
      u1.pathname === "/embed" && u1.searchParams.get("date") === date &&
        u1.searchParams.get("theme") === "dark" &&
        u1.searchParams.get("tz") === VISITOR_TZ,
      `the address stays under /embed with date, theme and tz (${u1.pathname}${u1.search})`,
    )
    const h1 = (await heights()).at(-1)
    check(
      h1 !== undefined && h1 !== h0,
      `the frame reports a new height after the day step (${h0} → ${h1})`,
    )
    check(
      await focuses(frame, "step-time"),
      "choosing a day moves focus to the Choose a time heading",
    )

    const slot = frame.locator(
      `section[aria-labelledby="step-time"] button:not([disabled])`,
    ).first()
    await slot.click()
    await frame.locator(FORM).waitFor({ timeout: 15_000 })
    await settle()
    check(
      await frame.evaluate(`window.__migNoReload === true`) === true,
      "choosing a time changes the view without a page load",
    )
    const u2 = new URL(frame.url())
    check(
      u2.pathname === "/embed" && u2.searchParams.has("slot") &&
        u2.searchParams.get("theme") === "dark",
      `the address keeps the slot and theme (${u2.search})`,
    )
    const h2 = (await heights()).at(-1)
    check(
      h2 !== undefined && h2 !== h1,
      `the frame reports a new height after the time step (${h1} → ${h2})`,
    )
    check(
      await focuses(frame, "step-details"),
      "choosing a time moves focus to the Your details heading",
    )
    check(
      await frame.locator(FORM).getAttribute("action") === "/embed/book",
      "the form posts to /embed/book",
    )
    check(
      await frame.locator(`${FORM} input[name="guestTz"]`).getAttribute(
            "value",
          ) === VISITOR_TZ &&
        await frame.locator(`${FORM} input[name="theme"]`).getAttribute(
            "value",
          ) === "dark",
      "the form carries the visitor's zone and the forced theme",
    )

    await frame.locator(`button[aria-label="Change date"]`).click()
    await frame.locator(DATE_CELL).first().waitFor()
    await settle()
    const h3 = (await heights()).at(-1)
    check(
      await frame.evaluate(`window.__migNoReload === true`) === true &&
        h3 !== undefined && h2 !== undefined && h3 < h2,
      `going back to the calendar shrinks the frame without a page load (${h2} → ${h3})`,
    )
    check(
      await focuses(frame, "step-date"),
      "Change on the day moves focus to the Choose a date heading",
    )

    await frame.locator(`button[data-calendar-date="${date}"]`).click()
    await frame.locator(
      `section[aria-labelledby="step-time"] button:not([disabled])`,
    ).first()
      .click()
    await frame.locator(`button[aria-label="Change time"]`).click()
    await frame.locator(SLOT).first().waitFor()
    check(
      await focuses(frame, "step-time"),
      "Change on the time moves focus to the Choose a time heading",
    )
    await frame.locator(
      `section[aria-labelledby="step-time"] button:not([disabled])`,
    ).first()
      .click()
    // Someone else takes this time while the guest types (mig#126).
    const hidden = (name: string) =>
      frame.locator(`${FORM} input[name="${name}"]`).getAttribute("value")
    const taken = await fetch(`${local}/embed/book`, {
      method: "POST",
      body: new URLSearchParams({
        name: "Someone Else",
        email: "else@example.com",
        date: (await hidden("date")) ?? "",
        slot: (await hidden("slot")) ?? "",
        website: "",
      }),
      redirect: "manual",
    })
    await taken.body?.cancel()
    check(
      new URL(taken.headers.get("location") ?? "", local).pathname ===
        "/embed/confirmed",
      "another booking takes the time the guest is on",
    )
    await fillForm(frame, "John Doe", "john@example.com")
    await frame.waitForURL(/[?&]err=/, { timeout: 30_000 })
    await frame.locator(
      `section[aria-labelledby="step-time"] button:not([disabled])`,
    ).first()
      .click()
    await frame.locator(FORM).waitFor({ timeout: 15_000 })
    // The form fills itself in an effect after hydration, so wait for it.
    const restored = await frame.waitForFunction(
      `document.querySelector('${FORM} input[name="name"]')?.value === "John Doe" &&
        document.querySelector('${FORM} input[name="email"]')?.value === "john@example.com"`,
      undefined,
      { timeout: 15_000 },
    ).then(() => true, () => false)
    check(
      restored,
      "after a time is taken under the guest, the next time's form keeps the name and email",
    )
    const before = smtp.mails.length
    await frame.locator(`${FORM} button[type="submit"]`).click()
    await frame.waitForURL(/\/embed\/confirmed\?/, { timeout: 30_000 })
    check(
      new URL(frame.url()).searchParams.get("theme") === "dark" &&
        smtp.mails.length > before,
      "with JavaScript, the form books and lands on /embed/confirmed in the forced theme",
    )
  } finally {
    await ctx.close()
  }
}

/**
 * BookingFlow's Change buttons and its slot loader (mig#178, mig#186):
 * Change on the day must clear a failed load's error, and Change on the
 * time must load the day's times when the load Back started failed.
 */
async function pickerWiring(browser: Browser, local: string) {
  const ctx = await browser.newContext({
    timezoneId: VISITOR_TZ,
    locale: "en-US",
    viewport: { width: 800, height: 900 },
  })
  try {
    const page = await ctx.newPage()
    let failSlots = false
    await page.route(
      "**/api/slots?*",
      (route) =>
        failSlots
          ? route.fulfill({ status: 500, body: "{}" })
          : route.continue(),
    )
    await page.goto(`${local}/embed`)
    await page.waitForURL(/[?&]tz=/, { timeout: 15_000 })
    const date = await pickDate(page)
    const day = page.locator(
      `section[aria-labelledby="step-date"] button[data-calendar-date="${date}"]`,
    )
    await day.waitFor({ timeout: 15_000 })
    const loadError = page.locator(`text=Could not load times`)
    const slotButton = page.locator(
      `section[aria-labelledby="step-time"] button:not([disabled])`,
    ).first()

    failSlots = true
    await day.click()
    await loadError.waitFor({ timeout: 15_000 })
    await page.locator(`button[aria-label="Change date"]`).click()
    await page.locator(DATE_CELL).first().waitFor()
    check(
      await loadError.count() === 0,
      "Change on the day clears the failed load's error",
    )

    failSlots = false
    await day.click()
    await slotButton.click()
    await page.locator(FORM).waitFor({ timeout: 15_000 })
    const withSlot = page.url()
    await page.locator(`button[aria-label="Change date"]`).click()
    await page.locator(DATE_CELL).first().waitFor()

    // Back returns to the picked time; its load of the day's times fails.
    failSlots = true
    await page.evaluate(`history.back()`)
    await loadError.waitFor({ timeout: 15_000 })
    check(
      page.url() === withSlot,
      `Back returns to the picked time (${page.url()})`,
    )
    failSlots = false
    await page.locator(`button[aria-label="Change time"]`).click()
    const shown = await slotButton.waitFor({ timeout: 15_000 }).then(
      () => true,
      () => false,
    )
    check(
      shown && await loadError.count() === 0,
      "Change on the time after Back loads that day's times",
    )
  } finally {
    await ctx.close()
  }
}

async function withoutJavaScript(browser: Browser, local: string, smtp: {
  mails: unknown[]
}) {
  const ctx = await browser.newContext({
    javaScriptEnabled: false,
    timezoneId: VISITOR_TZ,
    locale: "en-US",
    // mig#125: a dark system gets the dark palette with no script.
    colorScheme: "dark",
    viewport: { width: 800, height: 900 },
  })
  try {
    const page = await ctx.newPage()
    await page.goto(`${local}/embed`)
    const date = await pickDate(page)
    await page.locator(`a[data-calendar-date="${date}"]`).click({
      force: true,
    })
    await page.waitForURL(/[?&]date=/)
    await page.locator(`section[aria-labelledby="step-time"] a`).first()
      .click({ force: true })
    await page.waitForURL(/[?&]slot=/)
    check(
      new URL(page.url()).pathname === "/embed",
      "without JavaScript, links stay under /embed",
    )
    check(
      await page.evaluate(PAINTS_DARK) === true,
      "without JavaScript, a dark system gets the dark palette",
    )
    const slotUrl = page.url()
    await page.goto(
      `${slotUrl}&field=email&err=${encodeURIComponent("Enter your email.")}`,
    )
    check(
      await page.evaluate(EMAIL_BORDER_IS_DANGER) === true,
      "a field the server rejected draws the danger border",
    )
    await page.goto(slotUrl)
    const before = smtp.mails.length
    await fillForm(page, "Jane Roe", "jane.roe@example.com", true)
    await page.waitForURL(/\/embed\/confirmed\?/, { timeout: 30_000 })
    check(
      smtp.mails.length > before,
      "without JavaScript, /embed books end to end",
    )
  } finally {
    await ctx.close()
  }
}

// ─── Main ───────────────────────────────────────────────────────────

async function main(): Promise<void> {
  try {
    await Deno.stat(new URL("_fresh/server.js", ROOT))
  } catch {
    throw new Error("_fresh/server.js is missing: run `deno task build` first")
  }
  const { chromium } = (await import(PLAYWRIGHT)) as Playwright
  const tmp = await Deno.makeTempDir({ prefix: "mig-embed-check-" })
  const smtp = startSmtpSink()
  const port = freePort()
  const local = `http://127.0.0.1:${port}`
  const cancelSecret = btoa(
    String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))),
  )
  let server: Deno.ChildProcess | null = null
  let browser: Browser | null = null
  try {
    server = new Deno.Command(Deno.execPath(), {
      args: [
        "serve",
        "-A",
        "--unstable-temporal",
        `--port=${port}`,
        "_fresh/server.js",
      ],
      cwd: ROOT,
      clearEnv: true,
      env: {
        PATH: Deno.env.get("PATH") ?? "",
        HOME: Deno.env.get("HOME") ?? tmp,
        ...(Deno.env.get("DENO_DIR")
          ? { DENO_DIR: Deno.env.get("DENO_DIR")! }
          : {}),
        HOST_NAME: "Jane Doe",
        HOST_EMAIL: "jane@example.com",
        HOST_TZ: "Europe/Berlin",
        MEETING_URL: "https://video.example.com/jane-doe",
        WEEKLY_AVAILABILITY: "MON-FRI 09:00-17:00",
        SLOT_DURATION_MIN: "30",
        MIN_NOTICE_HOURS: "6",
        BOOKING_HORIZON_DAYS: "21",
        CANCEL_SECRET: cancelSecret,
        SMTP_HOST: "127.0.0.1",
        SMTP_PORT: String(smtp.port),
        SMTP_USER: "jane@example.com",
        SMTP_PASSWORD: "placeholder",
        SMTP_FROM: "Bookings <book@example.com>",
        // The local sink has no TLS (mig#98).
        SMTP_ALLOW_PLAINTEXT: "true",
        PUBLIC_URL: local,
        PORT: String(port),
        DATA_PATH: `${tmp}/bookings.json`,
        RATE_LIMIT_PER_5MIN: "100",
      },
      stdout: "null",
      stderr: "null",
    }).spawn()
    await waitForHealth(local, server)
    browser = await chromium.launch({
      // The parent page is about:blank framing a loopback address.
      args: ["--disable-features=LocalNetworkAccessChecks"],
    })
    await pickerWiring(browser, local)
    await withJavaScript(browser, local, smtp)
    await withoutJavaScript(browser, local, smtp)
  } finally {
    await browser?.close().catch(() => {})
    if (server) {
      try {
        server.kill("SIGTERM")
      } catch {
        // Already exited.
      }
      await server.status
    }
    smtp.close()
    await Deno.remove(tmp, { recursive: true })
  }
}

await main()

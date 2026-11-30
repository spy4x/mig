// The Lighthouse check of mig's public pages (`deno task lighthouse`):
// every page in lighthouserc.json beside this file must score, in
// Lighthouse mobile, at least 95 for performance and 100 for
// accessibility, best practices and SEO, the median of three runs
// ("Design gate" in the global agent rules).
//
//   deno task build && deno task lighthouse
//
// It serves the existing `_fresh/` build the way production runs it
// (`deno serve _fresh/server.js`), with the placeholder host from
// local-app.ts: weekdays 09:00-17:00 and no CalDAV calendar, so the
// booking page shows free slots. mig compresses nothing itself; in
// production Traefik gzips its text responses, so Lighthouse loads the
// pages through a small in-process gzip proxy that does the same
// (startGzipProxy), with no nginx to install. /confirmed is measured on a real booking,
// made here through the booking form's own POST /api/book; its mail
// goes to local-app.ts's SMTP sink. Reports land in .lighthouseci/.
// CI runs it in the `lighthouse` step (.woodpecker.yml). Needs a
// Chromium: `CHROME_PATH`, or the newest one Playwright installed.

import {
  freePort,
  startApp,
  startSmtpSink,
  waitForHealth,
} from "../local-app.ts"

const ROOT = new URL(`../../`, import.meta.url)
const RC = new URL(`lighthouserc.json`, import.meta.url)
/** Both deadlines outlast a slow CI host: 9 Lighthouse runs. */
const LHCI_DEADLINE_SEC = 1200
const SERVER_DEADLINE_SEC = LHCI_DEADLINE_SEC + 300

/** CHROME_PATH, or the newest Chromium in Playwright's browser folder. */
async function chromePath(): Promise<string> {
  const set = Deno.env.get(`CHROME_PATH`)
  if (set) return set
  const dir = Deno.env.get(`PLAYWRIGHT_BROWSERS_PATH`) ??
    `${Deno.env.get(`HOME`)}/.cache/ms-playwright`
  const builds: number[] = []
  try {
    for await (const e of Deno.readDir(dir)) {
      const m = e.name.match(/^chromium-(\d+)$/)
      if (m) builds.push(Number(m[1]))
    }
  } catch {
    // No such folder: fall through to the error below.
  }
  for (const build of builds.sort((a, b) => b - a)) {
    for (const sub of [`chrome-linux64`, `chrome-linux`]) {
      const path = `${dir}/chromium-${build}/${sub}/chrome`
      try {
        await Deno.stat(path)
        return path
      } catch {
        // Try the next layout.
      }
    }
  }
  throw new Error(`no Chromium found in ${dir}: set CHROME_PATH`)
}

/** Text types the production proxy compresses (rostok's Traefik
 *  `compression` middleware); everything else passes as it is. */
const COMPRESSED =
  /^(text\/|application\/(javascript|json|manifest\+json|xml)|image\/svg\+xml)/

/** Serves `upstream` on a free port with gzip on text responses, as
 *  Traefik does in front of mig in production: measured without it, the
 *  booking page scored 0.92 on performance (218 KiB uncompressed). */
function startGzipProxy(upstream: string): Deno.HttpServer {
  return Deno.serve(
    { hostname: `127.0.0.1`, port: 0, onListen() {} },
    async (req) => {
      const url = new URL(req.url)
      const forward = new Headers(req.headers)
      forward.delete(`host`)
      forward.set(`accept-encoding`, `identity`)
      const res = await fetch(`${upstream}${url.pathname}${url.search}`, {
        method: req.method,
        headers: forward,
        body: req.body,
        redirect: `manual`,
      })
      const type = res.headers.get(`content-type`) ?? ``
      const gzip = /\bgzip\b/.test(req.headers.get(`accept-encoding`) ?? ``)
      if (
        !res.body || !gzip || !COMPRESSED.test(type) ||
        res.headers.has(`content-encoding`)
      ) {
        return res
      }
      const headers = new Headers(res.headers)
      headers.delete(`content-length`)
      headers.set(`content-encoding`, `gzip`)
      headers.append(`vary`, `Accept-Encoding`)
      return new Response(res.body.pipeThrough(new CompressionStream(`gzip`)), {
        status: res.status,
        headers,
      })
    },
  )
}

/** Books the first free slot of the next 21 days through the form's
 *  POST and returns the /confirmed address it redirects to. */
async function bookOneSlot(base: string): Promise<string> {
  for (let day = 1; day <= 21; day++) {
    const date = new Date(Date.now() + day * 86_400_000).toISOString().slice(
      0,
      10,
    )
    const res = await fetch(`${base}/api/slots?date=${date}`)
    const { slots } = await res.json() as {
      slots: { time: string; available: boolean }[]
    }
    const slot = slots.find((s) => s.available)
    if (!slot) continue
    const booked = await fetch(`${base}/api/book`, {
      method: `POST`,
      body: new URLSearchParams({
        name: `Jane Doe`,
        email: `guest@example.com`,
        date,
        slot: slot.time,
        // The honeypot: the form always sends it, empty.
        website: ``,
      }),
      redirect: `manual`,
    })
    await booked.body?.cancel()
    const location = new URL(booked.headers.get(`location`) ?? ``, base)
    if (
      location.pathname !== `/confirmed` || !location.searchParams.has(`id`)
    ) {
      throw new Error(
        `booking ${date} ${slot.time} redirected to "${location}"`,
      )
    }
    return `${location.pathname}${location.search}`
  }
  throw new Error(`no free slot in the next 21 days`)
}

async function main(): Promise<number> {
  try {
    await Deno.stat(new URL(`_fresh/server.js`, ROOT))
  } catch {
    throw new Error(
      `_fresh/server.js is missing: run \`deno task build\` first`,
    )
  }
  const chrome = await chromePath()
  const tmp = await Deno.makeTempDir({ prefix: `mig-lighthouse-` })
  const smtp = startSmtpSink()
  const port = freePort()
  const base = `http://127.0.0.1:${port}`
  let server: Deno.ChildProcess | null = null
  let proxy: Deno.HttpServer | null = null
  let lhci: Deno.ChildProcess | null = null
  // A signal skips `finally`, so a killed run stops its children here.
  // Each runs under GNU `timeout`, which passes the signal to its whole
  // process group: Lighthouse's Chrome stops with it.
  const onSignal = (signal: Deno.Signal) => () => {
    for (const child of [server, lhci]) {
      try {
        child?.kill(`SIGTERM`)
      } catch {
        // Already exited.
      }
    }
    Deno.removeSync(tmp, { recursive: true })
    Deno.exit(signal === `SIGINT` ? 130 : 143)
  }
  const signals = [`SIGINT`, `SIGTERM`] as const
  const handlers = signals.map((signal) => {
    const handler = onSignal(signal)
    Deno.addSignalListener(signal, handler)
    return [signal, handler] as const
  })
  try {
    server = startApp({
      root: ROOT,
      port,
      smtpPort: smtp.port,
      dataDir: tmp,
      deadlineSec: SERVER_DEADLINE_SEC,
    })
    await waitForHealth(base, server)
    const confirmed = await bookOneSlot(base)
    proxy = startGzipProxy(base)
    const front = `http://127.0.0.1:${(proxy.addr as Deno.NetAddr).port}`

    const rc = JSON.parse(await Deno.readTextFile(RC))
    rc.ci.collect.url = (rc.ci.collect.url as string[]).map((path) =>
      `${front}${path === `/confirmed` ? confirmed : path}`
    )
    const config = `${tmp}/lighthouserc.json`
    await Deno.writeTextFile(config, JSON.stringify(rc))

    // Outside deno.json and deno.lock: a tool for this check only, pinned
    // here, with no package younger than a day. Lighthouse runs Chrome
    // from Node, which finds its packages only in a node_modules folder:
    // `--node-modules-dir=auto` makes one in the scratch folder, away from
    // the repository's own.
    const lhciDir = `${tmp}/lhci`
    await Deno.mkdir(lhciDir)
    lhci = new Deno.Command(`timeout`, {
      args: [
        `-k`,
        `5`,
        String(LHCI_DEADLINE_SEC),
        Deno.execPath(),
        `run`,
        `-A`,
        `--no-config`,
        `--no-lock`,
        `--node-modules-dir=auto`,
        `--minimum-dependency-age=1440`,
        `npm:@lhci/cli@0.15.1`,
        `autorun`,
        `--config=${config}`,
        `--upload.outputDir=${new URL(`.lighthouseci/reports`, ROOT).pathname}`,
      ],
      cwd: lhciDir,
      env: { CHROME_PATH: chrome },
      stdin: `null`,
      stdout: `inherit`,
      stderr: `inherit`,
    }).spawn()
    return (await lhci.status).code
  } finally {
    for (const [signal, handler] of handlers) {
      Deno.removeSignalListener(signal, handler)
    }
    if (server) {
      try {
        server.kill(`SIGTERM`)
      } catch {
        // Already exited.
      }
      await server.status
    }
    await proxy?.shutdown()
    smtp.close()
    await Deno.remove(tmp, { recursive: true })
  }
}

Deno.exit(await main())

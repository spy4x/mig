// Helpers for scripts that drive a local build of mig in a browser
// (scripts/screenshots.ts, scripts/embed-check.ts,
// scripts/lighthouse/run.ts): an in-process SMTP sink, so a booking
// succeeds and no mail leaves the machine, a free port, the app's start
// with placeholder settings, and a wait for the server's /health.

export interface CapturedMail {
  to: string
  raw: string
}

/** Accepts every message on 127.0.0.1 and keeps it in memory. Speaks
 *  just enough SMTP for nodemailer: EHLO, AUTH (any credentials),
 *  MAIL, RCPT, DATA, RSET, NOOP, QUIT. No STARTTLS is offered, and a
 *  STARTTLS command is refused, so a sender that requires TLS gets
 *  nothing; mig reaches it only with SMTP_ALLOW_PLAINTEXT=true. */
export function startSmtpSink(): {
  port: number
  mails: CapturedMail[]
  close(): void
} {
  const listener = Deno.listen({ hostname: "127.0.0.1", port: 0 })
  const mails: CapturedMail[] = []
  const serve = async () => {
    for await (const conn of listener) handle(conn).catch(() => {})
  }
  const handle = async (conn: Deno.Conn) => {
    const enc = new TextEncoder()
    const dec = new TextDecoder()
    const say = (line: string) => conn.write(enc.encode(`${line}\r\n`))
    let buf = ""
    let inData = false
    let authLoginSteps = 0
    let rcpt = ""
    await say("220 localhost mig local sink")
    const chunk = new Uint8Array(64 * 1024)
    while (true) {
      const n = await conn.read(chunk)
      if (n === null) break
      buf += dec.decode(chunk.subarray(0, n))
      while (true) {
        if (inData) {
          const end = buf.indexOf(`\r\n.\r\n`)
          if (end === -1) break
          mails.push({
            to: rcpt,
            raw: buf.slice(0, end).replaceAll(`\r\n..`, `\r\n.`),
          })
          buf = buf.slice(end + 5)
          inData = false
          await say("250 OK queued")
          continue
        }
        const eol = buf.indexOf(`\r\n`)
        if (eol === -1) break
        const line = buf.slice(0, eol)
        buf = buf.slice(eol + 2)
        const verb = line.split(" ")[0].toUpperCase()
        if (authLoginSteps > 0) {
          authLoginSteps--
          await say(
            authLoginSteps > 0 ? "334 UGFzc3dvcmQ6" : "235 Authenticated",
          )
        } else if (verb === "EHLO" || verb === "HELO") {
          await say("250-localhost")
          await say("250-AUTH PLAIN LOGIN")
          await say("250 8BITMIME")
        } else if (verb === "AUTH") {
          if (/^AUTH LOGIN\s*$/i.test(line)) {
            authLoginSteps = 2
            await say("334 VXNlcm5hbWU6")
          } else if (/^AUTH LOGIN /i.test(line)) {
            authLoginSteps = 1
            await say("334 UGFzc3dvcmQ6")
          } else {
            await say("235 Authenticated")
          }
        } else if (verb === "STARTTLS") {
          // What a relay without TLS answers. nodemailer sends STARTTLS
          // unasked when STARTTLS is required (lib/email.test.ts).
          await say("502 5.5.1 STARTTLS not supported")
        } else if (verb === "RCPT") {
          rcpt = line.match(/<([^>]*)>/)?.[1] ?? ""
          await say("250 OK")
        } else if (verb === "DATA") {
          inData = true
          await say("354 End data with <CR><LF>.<CR><LF>")
        } else if (verb === "QUIT") {
          await say("221 Bye")
          break
        } else {
          await say("250 OK")
        }
      }
    }
    conn.close()
  }
  serve()
  return {
    port: (listener.addr as Deno.NetAddr).port,
    mails,
    close: () => listener.close(),
  }
}

export function freePort(): number {
  const l = Deno.listen({ hostname: "127.0.0.1", port: 0 })
  const port = (l.addr as Deno.NetAddr).port
  l.close()
  return port
}

/** Starts the built app (`_fresh/server.js`) on 127.0.0.1:`port` with
 *  the placeholder host the browser scripts use (Jane Doe, weekdays
 *  09:00-17:00 in Europe/Berlin, no CalDAV calendar), so the booking
 *  page shows free slots. Mail goes to the sink on `smtpPort`; bookings
 *  are kept in `dataDir`. The server runs inside `timeout`, so it stops
 *  after `deadlineSec` even when this process is killed. */
export function startApp(opts: {
  root: URL
  port: number
  smtpPort: number
  dataDir: string
  deadlineSec: number
}): Deno.ChildProcess {
  const cancelSecret = btoa(
    String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))),
  )
  const local = `http://127.0.0.1:${opts.port}`
  return new Deno.Command(`timeout`, {
    args: [
      `-k`,
      `5`,
      String(opts.deadlineSec),
      Deno.execPath(),
      `serve`,
      `-A`,
      `--unstable-temporal`,
      `--host=127.0.0.1`,
      `--port=${opts.port}`,
      `_fresh/server.js`,
    ],
    cwd: opts.root,
    clearEnv: true,
    env: {
      PATH: Deno.env.get(`PATH`) ?? ``,
      HOME: Deno.env.get(`HOME`) ?? opts.dataDir,
      ...(Deno.env.get(`DENO_DIR`)
        ? { DENO_DIR: Deno.env.get(`DENO_DIR`)! }
        : {}),
      HOST_NAME: `Jane Doe`,
      HOST_EMAIL: `jane@example.com`,
      HOST_TZ: `Europe/Berlin`,
      MEETING_URL: `https://video.example.com/jane-doe`,
      WEEKLY_AVAILABILITY: `MON-FRI 09:00-17:00`,
      SLOT_DURATION_MIN: `30`,
      MIN_NOTICE_HOURS: `6`,
      BOOKING_HORIZON_DAYS: `21`,
      CANCEL_SECRET: cancelSecret,
      SMTP_HOST: `127.0.0.1`,
      SMTP_PORT: String(opts.smtpPort),
      SMTP_USER: `jane@example.com`,
      SMTP_PASSWORD: `placeholder`,
      SMTP_FROM: `Bookings <book@example.com>`,
      // The local sink has no TLS (mig#98).
      SMTP_ALLOW_PLAINTEXT: `true`,
      PUBLIC_URL: local,
      PORT: String(opts.port),
      DATA_PATH: `${opts.dataDir}/bookings.json`,
      RATE_LIMIT_PER_5MIN: `100`,
    },
    stdout: `null`,
    stderr: `null`,
  }).spawn()
}

export async function waitForHealth(
  base: string,
  server: Deno.ChildProcess,
): Promise<void> {
  let exited = false
  server.status.then(() => exited = true)
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (exited) throw new Error("the server exited before it became healthy")
    try {
      const res = await fetch(`${base}/health`)
      await res.body?.cancel()
      if (res.ok) return
    } catch {
      // Not listening yet.
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error("the server did not answer /health within 30 s")
}

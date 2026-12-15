# AGENTS.md — mig

Read `README.md` and `CONTRIBUTING.md` first. The global agent instructions own
Git Flow, review and cleanup; this file adds what is specific to this repo.

## Stack

- **Language:** TypeScript on Deno 2.x
- **Framework:** [Fresh 2](https://fresh.deno.dev/) (Preact + JSX, islands
  architecture)
- **Styling:** Tailwind CSS v4 (utility classes only — no custom CSS files)
- **Container:** Debian-based, two-stage build (`denoland/deno:debian-2.9.5` for
  both stages — the alpine variant's musl libc can't load `@tailwindcss/oxide`'s
  native binding). The build stage runs `deno install --frozen` then
  `deno task build` (Vite) to produce `_fresh/`, no Node.js or npm involved; the
  runtime stage copies only `_fresh/` and `static/` and serves them with
  `deno serve -A --port=${PORT} _fresh/server.js` — not the `deno compile`
  binary from `deno task compile`, which is a separate, unused-in-prod option.
  The runtime stage runs as `deno` (uid/gid 1993, already created by the base
  image), not root; `/data` (`DATA_PATH`'s parent dir) is created and chowned to
  `deno` before `USER deno`, so a _new_, empty Docker named volume mounted there
  inherits that ownership. A named volume mig already wrote to under an older,
  root-run image stays owned by root — see CHANGELOG's upgrade note. A host bind
  mount needs to be writable by uid 1993 itself — see README's Docker quick
  start.
- **CI:** Woodpecker, `.woodpecker.yml`; every step and when it runs is listed
  under "CI" below.
- **Storage:** JSON file (`./data/bookings.json`) + in-process async mutex
- **Email:** SMTP via `@spy4x/email` (`nodemailer` underneath, pinned by that
  package)
- **IDs:** UUID version 7 (time-sortable), from
  `@spy4x/platform/universal/uuid`. A booking stored before mig#110 keeps its
  ULID; ids are looked up as plain strings, so both shapes work.

## Invariants

- **One owner, no auth.** Single-tenant by design — owner is defined by env vars
  (`HOST_NAME`, `HOST_EMAIL`). No login, no admin UI, no DB.
- **Configuration is code.** All booking behaviour (working hours, blocked
  dates, slot duration, notice horizon, meeting URL, SMTP creds) lives in
  environment variables. Changing behaviour = restarting the container.
- **Stateless cancel tokens.** A booking stores
  `sha256(raw token + CANCEL_SECRET)` (`@spy4x/platform/tokens`) twice: one for
  the guest's link, one for the owner's, so a cancellation records who made it.
  Each raw token goes only in its own email. `CANCEL_SECRET` needs at least 32
  printable ASCII characters. No per-booking revoke — rotate `CANCEL_SECRET` to
  invalidate all.
- **No background jobs.** Everything is request/response. No cron, no reminder
  worker. v1 has no reminder emails.
- **Single instance only.** In-memory mutex serialises writes within the
  process. Multi-replica deployment is out of scope.

## Architecture

```
src/
├── main.ts                  — production entry (deno serve)
├── dev.ts                   — dev entry (vite)
├── binary.ts                — `deno task compile` entry, serves the embedded _fresh/
├── deno.json                — Fresh imports, tasks, lint config
├── routes/
│   ├── _app.tsx             — HTML shell, theme bootstrap
│   ├── _404.tsx             — not found
│   ├── _500.tsx             — error
│   ├── index.tsx            — standalone booking page
│   ├── confirmed.tsx        — standalone confirmation / cancelled page
│   ├── cancel.tsx           — GET form + POST action
│   ├── embed/
│   │   ├── index.tsx        — /embed iframe variant (BookingFlow, basePath /embed)
│   │   ├── confirmed.tsx    — /embed/confirmed, no Header/Footer/ThemeToggle
│   │   └── book.ts          — POST /embed/book, redirects stay under /embed
│   └── api/
│       ├── book.ts          — POST /api/book (standalone; shares lib/book.ts)
│       └── slots.ts         — GET slots for a date (JSON)
├── islands/
│   ├── BookingFlow.tsx      — date → time → form; on / and /embed, works without JS
│   ├── BookingSubmit.tsx    — standalone submit button: spinner, guestTz, field errors
│   └── ThemeToggle.tsx      — the library's ThemeToggle on mig's theme store
├── lib/
│   ├── config.ts            — env parsing: arktype schema read through @spy4x/server's loadConfig
│   ├── config-issue.ts      — mig's fixed startup wording per variable, over ConfigError.issues
│   ├── availability.ts      — weekly pattern + blocked-dates parser
│   ├── bookings.ts          — JSON store (mutex + atomic write: @spy4x/platform)
│   ├── cancel-token.ts      — whose cancel link (guest's or owner's) a token is
│   ├── rate-limit.ts        — booking rate limiter: 5-minute window, bounded bucket count
│   ├── email.ts             — email content; sending via @spy4x/email
│   ├── notify.ts            — ntfy pushes (client: @spy4x/integrations), NTFY_MODE
│   ├── calendar.ts          — booking → owner's CalDAV calendar, CALDAV_* (client: @spy4x/caldav)
│   ├── invite.ts            — booking → .ics invite (writer: @spy4x/time/ics)
│   ├── clock.ts             — mig's zone labels, slot instants (zone helpers: @spy4x/time/tz)
│   ├── validators.ts        — shared arktype schema for booking submission (email: @spy4x/platform)
│   ├── field-messages.ts    — one wording per form mistake, shared by validators.ts and BookingSubmit
│   ├── book.ts              — POST /api/book + POST /embed/book handler
│   ├── confirmed-data.ts    — shared /confirmed + /embed/confirmed lookup
│   ├── picker-links.ts      — basePath-aware hrefs + pushed addresses for the picker
│   ├── picker-state.ts      — the picker's slot loader (abort + stale guard) and Back/Forward sync
│   ├── guest-tz-script.ts   — inline timezone-capture script for /embed's form
│   ├── theme.ts             — theme bootstrap script + /embed's ?theme= parser
│   ├── height-report-script.ts — /embed's postMessage height-reporting script
│   └── booked-report-script.ts — /embed/confirmed's one-time mig:booked postMessage script
├── components/              — server-side Preact components (no hydration); PickerCalendar wires
│                              the library's Calendar to the picker links; Header: SiteHeader, BrandMark
├── scripts/screenshots.ts   — writes the README pictures (see "Screenshots")
├── media/demo/              — the demo video, its captions and music; recipe/ remakes it (see "Demo video")
├── scripts/embed-check.ts   — /embed in a real browser, with and without JS
├── scripts/local-app.ts     — SMTP sink + server helpers for the screenshot, embed-check and demo-video scripts and lib/email.test.ts
└── data/.gitkeep            — runtime mount point
```

## Conventions

- **Idiomatic TypeScript:** `deno fmt` clean, `deno lint` clean, `deno check`
  clean. Never commit with failures.
- **Indent:** 2 spaces, double quotes, no semis, 100-col. Double quotes override
  the global "backticks for strings" rule; backticks only for interpolation.
- **IDs as strings** — never numbers.
- **Functional over OO.** Small pure functions; class only when state genuinely
  needs encapsulation (`AsyncMutex`, `BookingsStore`).
- **Errors as data** — return `{ ok: true, value } | { ok: false, error }` for
  expected failure modes (validation, conflict). `throw` only for programmer
  errors and truly exceptional cases.
- **No third-party deps without justification.** `deno.json`'s imports are the
  budget: Fresh (`fresh`, `@fresh/plugin-vite`), Preact (`preact`,
  `preact-render-to-string`, `@preact/signals`), Tailwind (`tailwindcss`,
  `@tailwindcss/vite`), `vite`, `arktype`, `@std/assert`, and the owner's own
  shared libraries, pinned exactly: `@spy4x/time` (zone math, the `.ics`
  writer), `@spy4x/platform` (rate limiter, tokens, mutex, atomic JSON write,
  input predicates, `Result`), `@spy4x/email` (SMTP sender, HTML shell),
  `@spy4x/integrations` (ntfy client), `@spy4x/net` (bounded request body),
  `@spy4x/server` (`loadConfig`, the startup error's per-variable reasons),
  `@spy4x/caldav` (the CalDAV client that writes the owner's calendar),
  `@spy4x/preact-signals` (the theme store and its first-paint script) and the
  design-system packages `@spy4x/preact-ui` (`Button`, `Card`, `BrandMark`,
  `ThemeToggle`, `Notice`, `EmptyState`, `ErrorState`, `Field`, `Input`,
  `Textarea`, `LoadingSpinner`, `useFocusOnError`, `honeypotField`),
  `@spy4x/preact-system` (`Calendar`, `SiteHeader`, `SEOHead`),
  `@spy4x/preact-icons` and `@spy4x/preact-theme` (tokens, preset, the ink
  palette and the Vite plugins in `vite.config.ts`). Before writing a helper or
  a component, check whether one of those already has it. Anything else needs a
  comment.
- **Colours.** mig's teal, `oklch(0.5 0.09 178)` (`#097463`), reaches the
  library's components through the library's own tokens: `static/styles.css`
  sets `--color-primary`, `--color-accent` and the fields' focus ring
  `--color-primary-muted` after the theme's `@import` lines, and nothing else.
  Neutrals are the library's: cool gray in light, the ink palette in dark
  (`<html data-theme="ink">` on every page, so `.dark` alone switches it;
  /embed's forced theme is `data-forced-theme`). When `THEME` is `auto` and no
  theme is forced, `<html>` also carries `data-theme-auto`, so a dark system
  gets the dark palette without JavaScript; every value mig sets on `.dark` is
  set for that marker under `prefers-color-scheme: dark` too. Fonts are Geist,
  self-hosted in `static/fonts/`. The emails' links are `#46bba5`. A page
  background is `bg-canvas`, a card is `bg-surface`; never write the library's
  purple or gray classes in mig's own markup.
- **One `@preact/signals`.** `@spy4x/preact-signals` (and every other
  `@spy4x/preact-*` package, at 8.x) imports `npm:@preact/signals@^2.5.1`. A
  second copy next to mig's own hooks into Preact twice and server rendering
  throws "Cycle detected", so `deno.json` maps that specifier to mig's
  `@preact/signals`. Bumping `@spy4x/preact-signals` means checking which
  version it now imports and moving that mapping with it.
- **Concurrency:** every mutation goes through `bookings.mutate()` which
  acquires the in-process mutex. Never read-then-write the JSON directly.

## Env vars

See `.env.example` for the full list. All vars validated at startup — the
process exits 1 if any required var is missing or malformed.

### Build version

`MIG_VERSION` is a single optional string rendered in the footer inline with the
"Powered by mig" attribution: `Powered by mig v0.2.0`. It's how the host (and a
fresh agent on support duty) confirms at a glance which build is live.

- **Source of truth:** `Deno.env.get("MIG_VERSION")` read by `lib/config.ts`.
- **Default:** `"dev"` so `deno task dev` shows `Powered by mig vdev` without
  needing any env wiring.
- **Container injection:** the `Dockerfile` declares an `ARG MIG_VERSION=dev`
  and exposes it via `ENV MIG_VERSION=${MIG_VERSION}`. Pass it at build time so
  each image carries its own identifier:

  ```bash
  docker build \
    --build-arg MIG_VERSION=$(git rev-parse --short HEAD) \
    -t mig:abc1234 .
  ```

  Semver is the recommended format (`0.2.0`, `1.0.0`) so the footer reads as
  `Powered by mig v0.2.0`. Short SHAs also work — they just read as
  `Powered by mig vabc1234`.

- **Footer:** `components/Footer.tsx` adds the `v` prefix at render time, so
  callers can pass either `0.2.0` or `v0.2.0`. Hidden when `HIDE_BRANDING=true`
  (the footer line is one unit — branding and version share the same hide flag
  now).

## Commands

```bash
deno task hooks:install # once per clone: pre-push refuses a push while check is red
deno install           # once per fresh worktree, before tests or the check
deno task dev          # vite dev server, HMR
deno task build        # production build → _fresh/
deno task start        # serve the build
deno task check        # fmt + lint + type-check
deno task test         # unit tests
deno task compile      # build + deno compile (binary.ts) → ./mig
deno task smoke:binary # start ./mig and check it serves pages
deno task demo-video   # build, record and encode the demo video → media/demo/
deno task demo-video:encode # re-encode media/demo/ from the last raw take
deno task lighthouse   # Lighthouse budget of the public pages on _fresh/
```

## Screenshots

```bash
deno task build && deno task screenshots
```

`scripts/screenshots.ts` writes only the pictures in use: the README's
confirmation email in a dark mail-client frame (`docs/screenshots/`) and
`docs/social-preview.png`, which the owner uploads by hand in the GitHub
repository settings. The social preview's hero, the dark booking page, is taken
into the throwaway directory, not the repository. The pictures are placeholders
only: "Jane Doe", example.com addresses and Europe/Berlin, never real data, so
rerunning the command is always safe to commit. How the email's mail-client
frame is built is in `.claude/skills/email-screenshot-frame/SKILL.md`.

It serves the existing `_fresh/` build on a free port with a throwaway data file
and its own in-process SMTP sink, so the booking it makes succeeds and no mail
leaves the machine. Chromium maps `meet.example.com` to that server and every
other host name to nothing. Browser time zone and locale are fixed
(`Europe/Berlin`, `en-US`), never the machine's own; the picked date is the
first full weekday after today (in the next month when the shown one has none
left; `scripts/pickable-date.ts`, shared with the embed check), so the dates in
the pictures move with the day the command runs. PNGs over 400 KB are quantised
with ImageMagick when it is installed.

Playwright is pinned inside the script (`npm:playwright@1.63.0`), not in
`deno.json`'s imports: it is a dev-only tool outside the dependency budget. The
task runs with `--node-modules-dir=none --no-lock`, so neither `node_modules`
nor `deno.lock` changes. It launches Playwright 1.63.0's own Chromium build from
`~/.cache/ms-playwright`; install it once with
`deno run -A --node-modules-dir=none --no-lock npm:playwright@1.63.0 install chromium`
(Chromium 1243) if it is missing.

## Demo video

```bash
deno task demo-video
```

`media/demo/` holds the one canonical demo video (`demo.webm`, `demo.mp4`), its
posters, `captions.vtt` (the burned-in captions and the transcript other sites
read), `music.opus` and `MUSIC.md`. The README shows `poster.webp` linked to
https://antonshubin.com/tools/mig; other sites copy these files at a pinned
commit and never re-record. `media/demo/recipe/README.md` has the steps and
requirements: the recorder books a meeting on the built app against a throwaway
Mailpit container, with the same placeholder data as the screenshots, and the
encoder (`deno task demo-video:encode`, runnable alone from the last raw take in
the gitignored `media/demo/take/`) adds the cards, captions and music. Remake it
after a change to the booking page, the confirmation page or the email.

## Embed browser check

```bash
deno task build && deno task embed:check
```

`scripts/embed-check.ts` frames the built `/embed` in Chromium and checks that
picking a day and a time needs no page load, that each step posts a new
`mig:height`, that a booking completes both with and without JavaScript, and
that the Change buttons clear a failed slot load and reload a day's times after
Back (`/api/slots` answers 500 on demand). It uses the same Playwright pin,
Chromium install and SMTP sink as the screenshots script. CI runs it as the
`embed-check` step on every pull request and push to `main`; run it by hand
before pushing a change to `/embed`, `BookingFlow` or the height script.

## Lighthouse check

```bash
deno task build && deno task lighthouse
```

Every page in `scripts/lighthouse/lighthouserc.json` (`collect.url`, paths only:
`/`, `/confirmed`, `/embed`) must score, in Lighthouse mobile, at least 95 for
performance and 100 for accessibility, best practices and SEO, the median of
three runs. Add a new public page to that list. `scripts/lighthouse/run.ts`
starts `_fresh/server.js` with the placeholder host (`startApp` in
`scripts/local-app.ts`: weekdays 09:00-17:00, no CalDAV calendar, so the booking
page has free slots), books one slot through `POST /api/book` so `/confirmed` is
measured on a real booking, and puts an in-process gzip proxy in front, as
Traefik compresses in production. It runs `@lhci/cli` 0.15.1 outside `deno.json`
and `deno.lock`, and needs Node.js and a Chromium (`CHROME_PATH`, or the newest
one in `~/.cache/ms-playwright`). Reports land in the gitignored
`.lighthouseci/`. CI runs it as the `lighthouse` step on every pull request and
push to `main`.

## CI

Woodpecker pipeline (`.woodpecker.yml`) on `denoland/deno:debian-2.9.5`
(matching the Dockerfile's build stage — the alpine variant's musl libc can't
load `@tailwindcss/oxide`'s native binding, so `deno task build` fails under
it). `nodeModulesDir` is `"manual"` in `deno.json`, so `deno install` must run
before any task that touches TypeScript or builds: the `check` step runs it
right after `deno --version`. The step calls the manifest's tasks instead of
repeating their commands, so the pipeline can't drift from `deno task check`:

- `deno install --frozen`
- `deno task check` (fmt --check + lint + type check)
- `deno task test`
- `deno task build`
- `deno task compile` + `deno task smoke:binary` (the standalone binary starts
  and serves pages)

`check` runs on push, pull request, tag and `manual` events, so it can also be
started by hand from the Woodpecker UI.

Every step, in `.woodpecker.yml`'s order (push means a push to `main`; tag means
a `v<digit>` tag):

| Step                 | Runs on               | Waits for                | Does                                                                    |
| -------------------- | --------------------- | ------------------------ | ----------------------------------------------------------------------- |
| `release-guard`      | tag                   | nothing                  | fails unless the tagged commit is on `main`                             |
| `check`              | push, PR, tag, manual | nothing                  | the commands listed above                                               |
| `image-build`        | PR                    | nothing                  | builds the Dockerfile with kaniko, `--no-push`, no secrets              |
| `embed-check`        | push, PR              | `check`                  | `deno task embed:check` on `check`'s `_fresh/`, in the Playwright image |
| `lighthouse`         | push, PR              | `check`, `embed-check`   | `deno task lighthouse` on `check`'s `_fresh/`, in the Playwright image  |
| `build`              | tag                   | `release-guard`, `check` | builds the release image into `image.tar`, no secrets                   |
| `push`               | tag                   | `build`                  | publishes `image.tar` to Docker Hub with crane                          |
| `dockerhub-overview` | tag                   | `push`                   | copies `docs/dockerhub.md` into the Docker Hub overview, fail-open      |

`embed-check` runs on `mcr.microsoft.com/playwright:v1.63.0-noble`, which
carries the Chromium of the Playwright version `scripts/embed-check.ts` pins. It
installs only Deno, the same release as the `check` image, from GitHub with its
checksum checked. Bump the image tag together with the script's pin, and the
Deno download and its checksum together with the `check` image.

`deno install` always runs with `--frozen`: without it, a `deno.lock` that no
longer matches `deno.json` is silently rewritten instead of failing the build.

**The Dockerfile's build stage honours `deno.lock` the same way.** It keeps
`deno.lock` in the build context and runs `deno install --frozen` before
`deno task build`, in the same image as CI, with no Node.js or npm. So the
published image carries exactly the versions CI tested. Never reintroduce a
separate install (such as `npm install` by `^` range) in the build stage.
`.dockerignore` keeps a host `node_modules` out of the build context, because
`deno install --frozen` builds its own there.

The release is two steps, `build` then `push`, on a `v<digit>` tag after
`release-guard` and `check`. It publishes `antonshubin/mig` to Docker Hub:
`v1.2.3` and `latest`, built with `MIG_VERSION=1.2.3`. A pre-release tag such as
`v1.2.3-rc.1` is published under its own name and never moves `latest`. No step
uses a Docker socket, a volume or privileged mode. The repository is untrusted
in Woodpecker and must stay so. The only agent runs on a private server that
holds other projects and their keys, and a step allowed to mount its Docker
socket is root there.

- `build` runs kaniko (`martizih/kaniko`, a maintained fork of the archived
  GoogleContainerTools project) with `--no-push` and writes the image to
  `image.tar` in the workspace. It holds no secret, because kaniko runs the
  Dockerfile's RUN lines in its own container: anything in that container, a
  login included, is readable by every dependency the build installs.
- `push` runs crane (go-containerregistry's `crane/debug` image, for its busybox
  shell) and never repository code. It is the only release step that receives
  `DOCKER_USERNAME` and `DOCKER_PASSWORD`, enabled for the tag event only. It
  logs in with the password on stdin, pushes `image.tar` under the tag and adds
  `latest` with `crane tag`. The tags come from `CI_COMMIT_TAG`, never from a
  workspace file. Never merge the two steps back into one.
- Every image in the pipeline is pinned by version and digest, so a moved tag
  cannot change what runs next to the login.
- `release-guard` fails the pipeline unless the tagged commit is already on
  `main` (`git merge-base --is-ancestor`, after fetching `main` in full, since
  the clone is shallow), and `build` waits for it. It catches a mistaken tag; it
  is not a security boundary. Woodpecker reads `.woodpecker.yml` from the tagged
  commit and hands secrets out by event, so a tag on a commit whose own pipeline
  file lacks the guard still reaches the secrets.
- The pipeline runs by `depends_on` (`image-build` has an empty one), so a step
  without `depends_on` starts at once. On a tag, `release-guard` and `check`
  start together; every step that receives a secret waits for both through
  `build`. A `depends_on` may only name a step that runs on the same event:
  Woodpecker refuses the pipeline when it names one that `when` filtered out.
- `image-build` builds the same Dockerfile with the same kaniko image on every
  pull request, with `--no-push` and no secrets, so a broken Dockerfile fails
  the pull request, not the release.
- `latest` follows the most recently pushed release tag, not the highest
  version. Never push or re-run an older release tag; tag a backport as a
  pre-release (`v1.2.4-rc.1`) instead.
- Never add `volumes`, `privileged` or a Docker socket mount to a step, and
  never mark the repository trusted to make one work: that hands every pull
  request that touches `.woodpecker.yml`, forks included, root on the agent
  host.

`dockerhub-overview` runs after `push` on the same tags and copies
`docs/dockerhub.md` into the image's Docker Hub overview, logging in with the
same two secrets. The overview is a separate file, not the README, because the
README's relative links and images break on Docker Hub. The step is fail-open:
if Docker Hub refuses (for example, an access token without the "Read, Write,
Delete" scope the overview needs), it prints
`warning: Docker Hub overview not updated` and the release still passes. After a
release, check `https://hub.docker.com/v2/repositories/antonshubin/mig/`'s
`full_description` to confirm it took.

Woodpecker substitutes `${VAR}` in the whole file before it parses the YAML,
including steps that will not run. An empty variable can turn a command into
invalid YAML: `mig:${CI_COMMIT_TAG} -t` became `mig: -t`, which YAML reads as a
map. Write a variable the shell should expand at run time as `$${VAR}`.

## Hard rules

- **NEVER hardcode real domains, emails, or hosts.** Templates only.
- **Single-process assumption.** No multi-instance; do not add distributed locks
  or external stores.
- **No background jobs in v1.** Reminders come later, if ever.

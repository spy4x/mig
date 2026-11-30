# Configuring mig

All behaviour comes from environment variables, validated at startup: a missing
or malformed required variable stops the process.
[`.env.example`](../.env.example) is a commented template.

| Env var                | Required | Default | Description                                                                                                                                                                                                                                              |
| ---------------------- | -------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HOST_NAME`            | yes      | —       | Owner's display name                                                                                                                                                                                                                                     |
| `HOST_EMAIL`           | yes      | —       | Owner's email (receives booking + cancel notifications)                                                                                                                                                                                                  |
| `HOST_TZ`              | yes      | —       | IANA timezone, e.g. `Europe/Berlin`                                                                                                                                                                                                                      |
| `MEETING_URL`          | yes      | —       | Static meeting URL embedded in every confirmation                                                                                                                                                                                                        |
| `WEEKLY_AVAILABILITY`  | yes      | —       | Comma-separated `DAY HH:MM-HH:MM` list, e.g. `MON-FRI 09:00-17:00` (see below)                                                                                                                                                                           |
| `SLOT_DURATION_MIN`    | yes      | —       | Slot length in minutes (e.g. 30)                                                                                                                                                                                                                         |
| `CANCEL_SECRET`        | yes      | —       | Secret for cancel links: at least 32 printable ASCII characters, e.g. `openssl rand -base64 32`                                                                                                                                                          |
| `SMTP_HOST`            | yes      | —       | SMTP server hostname                                                                                                                                                                                                                                     |
| `SMTP_PORT`            | yes      | `587`   | SMTP port                                                                                                                                                                                                                                                |
| `SMTP_USER`            | yes      | —       | SMTP username                                                                                                                                                                                                                                            |
| `SMTP_PASSWORD`        | yes      | —       | SMTP password. Wrap in single quotes if it contains shell-special characters.                                                                                                                                                                            |
| `SMTP_FROM`            | yes      | —       | From address (`Name <addr@example.com>`)                                                                                                                                                                                                                 |
| `SMTP_ALLOW_PLAINTEXT` | no       | `false` | `true`/`1`/`yes` sends without TLS when the relay offers no STARTTLS. Default `false`: STARTTLS is required on every port but 465 (implicit TLS), and a relay without it gets no email. Only for a relay on the same host or a private network.          |
| `PUBLIC_URL`           | yes      | —       | Absolute URL where mig is reachable (for links in emails)                                                                                                                                                                                                |
| `MIN_NOTICE_HOURS`     | no       | `6`     | Minimum hours from now until first bookable slot                                                                                                                                                                                                         |
| `BOOKING_HORIZON_DAYS` | no       | `14`    | Maximum days ahead bookable                                                                                                                                                                                                                              |
| `BLOCKED_DATES`        | no       | —       | Blocked dates, see syntax below                                                                                                                                                                                                                          |
| `RATE_LIMIT_PER_5MIN`  | no       | `1`     | Max bookings per IP per 5 minutes                                                                                                                                                                                                                        |
| `TRUSTED_PROXY_HEADER` | no       | —       | The one header mig reads a visitor's address from, for the rate limit: `cf-connecting-ip`, `x-forwarded-for` or `x-real-ip`. Unset trusts no header. Any other value stops startup. See [Behind a reverse proxy](self-hosting.md#behind-a-reverse-proxy) |
| `THEME`                | no       | `auto`  | Default theme for a visitor who hasn't picked one with the toggle: `light`, `dark`, or `auto` (follow OS). `/embed` uses it unless `?theme=light` or `?theme=dark` is given                                                                              |
| `PORT`                 | no       | `8080`  | HTTP listen port                                                                                                                                                                                                                                         |
| `HIDE_BRANDING`        | no       | `false` | `true`/`1`/`yes` hides the "Powered by mig" footer + GitHub link; `false`/`0`/`no`/empty/absent shows it. Case-insensitive, trimmed. Any other value stops startup.                                                                                      |
| `GITHUB_URL`           | no       | (see)   | Override the URL the footer links to. Defaults to `https://github.com/spy4x/mig`                                                                                                                                                                         |
| `NTFY_URL`             | no       | —       | NTFY server base URL (e.g. `https://ntfy.example.com`). All four NTFY vars must be set to enable.                                                                                                                                                        |
| `NTFY_TOPIC`           | no       | —       | NTFY topic to publish to.                                                                                                                                                                                                                                |
| `NTFY_TOKEN`           | no       | —       | NTFY bearer token.                                                                                                                                                                                                                                       |
| `NTFY_MODE`            | no       | `all`   | Which events push: `all`, `errors`, `booking`, or `cancel`. `errors` covers failed emails and failed calendar writes.                                                                                                                                    |
| `CALDAV_CALENDAR_URL`  | no       | —       | Full URL of the CalDAV calendar every booking is written to, such as a "Meetings" calendar. `https://`, or `http://` on localhost only, with no username or password in it. Set all three `CALDAV_*` or none.                                            |
| `CALDAV_USERNAME`      | no       | —       | CalDAV login. No colon.                                                                                                                                                                                                                                  |
| `CALDAV_PASSWORD`      | no       | —       | CalDAV password; an app password is best. Never logged, mailed or shown.                                                                                                                                                                                 |
| `BOOKING_FIELDS`       | no       | —       | Your own plain-text questions on the booking form, as a JSON list. The answers reach you only. See [below](#your-own-questions-booking_fields)                                                                                                           |

`DATA_PATH` (where bookings are stored) and `MIG_VERSION` (the version shown in
the footer) are described in [`.env.example`](../.env.example).

## `WEEKLY_AVAILABILITY` syntax

Each entry: `DAY HH:MM-HH:MM`. `DAY` is
`MON`/`TUE`/`WED`/`THU`/`FRI`/`SAT`/`SUN`. A range `MON-FRI` expands to all
weekdays. Multiple ranges comma-separated.

```
MON-FRI 09:00-17:00          # weekdays, 9-17
MON-FRI 09:00-12:00,MON-FRI 14:00-18:00  # split with lunch
MON-THU 10:00-20:00,FRI 09:00-15:00      # different hours per day
```

## `BLOCKED_DATES` syntax

Single dates or ranges. Both `DD.MM.YYYY` and `YYYY-MM-DD` accepted. Inclusive
on both ends. Comma-separated, whitespace tolerant.

```
2026-12-24,2026-12-25,2026-12-26          # three single dates
01.01.2027-10.01.2027                    # a date range
01.01.2027-10.01.2027,04.07.2027        # range + single
```

## The owner's calendar (CalDAV)

With `CALDAV_CALENDAR_URL`, `CALDAV_USERNAME` and `CALDAV_PASSWORD` set, mig
writes every new booking into that calendar as an event named after the guest,
with the guest's address, notes, the meeting link and your cancel link in its
description. Cancelling the booking, from either cancel link, deletes the event.

The calendar URL is the calendar collection itself, not the server's root: on
Stalwart, `https://mail.example.com/dav/cal/<account>/<calendar id>/`. A
dedicated calendar keeps bookings apart from your own events.

A calendar failure never stops a booking or a cancellation. mig logs it, and
your "New booking" email says the event was not added, so you can add it from
the attached `.ics` file; an ntfy push goes out too when ntfy is set up. mig
does not retry. The event carries no organizer or attendees, so a calendar
server that sends invitations itself (Stalwart does) never mails the guest a
second one.

## Your own questions (`BOOKING_FIELDS`)

`BOOKING_FIELDS` adds plain-text questions to the booking form, after Notes. It
is a JSON list of at most 10 questions:

```
BOOKING_FIELDS='[{"label":"Where did you find me?","required":true}]'
```

| Key         | Required | Default | Meaning                                       |
| ----------- | -------- | ------- | --------------------------------------------- |
| `label`     | yes      | —       | The question, 1 to 100 characters on one line |
| `required`  | no       | `false` | The guest cannot book without answering       |
| `maxLength` | no       | `200`   | The longest answer, 1 to 500 characters       |

Any other key, malformed JSON or a value out of range stops startup. Unset, the
form is as it always was.

The answers reach you only: your "New booking" email, the invite attached to it,
your calendar event and your ntfy push. The guest's email, the guest's invite
and every page leave them out. Your calendar event carries no attendees, so a
calendar server never sends it to the guest.

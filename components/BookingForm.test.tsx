import { assert, assertEquals } from "@std/assert"
import { renderToString } from "preact-render-to-string"
import { BookingForm } from "./BookingForm.tsx"

function render(
  basePath: string,
  extra: Partial<Parameters<typeof BookingForm>[0]> = {},
): string {
  return renderToString(
    <BookingForm
      date="2027-01-04"
      slot="09:00"
      dateLabel="Monday, 4 January 2027"
      durationMin={30}
      hostName="Jane Doe"
      confirmLabel="Confirm — Mon, 4 Jan, 09:00"
      basePath={basePath}
      {...extra}
    />,
  )
}

// ─── The host's own questions (BOOKING_FIELDS, mig#132) ──────────────

const QUESTIONS = [
  { label: "Where did you find me?", required: true, maxLength: 120 },
  { label: "Company", required: false, maxLength: 200 },
]

for (const base of ["", "/embed"]) {
  Deno.test(`BookingForm on ${base || "/"}: each question is a labelled one-line input after Notes`, () => {
    const html = render(base, { bookingFields: QUESTIONS })
    const first = html.match(/<input\b[^>]*\bname="answer-1"[^>]*>/)?.[0] ?? ""
    assert(first.includes('id="f-answer-1"'), first)
    assert(/\brequired\b/.test(first), first)
    assert(first.includes('maxlength="120"'), first)
    // Required is marked the way the name and email are: an asterisk.
    const label = (id: string) =>
      html.match(new RegExp(`<label for="${id}"[^>]*>.*?</label>`))?.[0] ?? ""
    assert(label("f-answer-1").includes(">Where did you find me?<"), "label")
    assert(label("f-answer-1").includes(">*</span>"), label("f-answer-1"))
    assert(label("f-name").includes(">*</span>"), "same mark as the name")
    assertEquals(label("f-answer-2").includes("*"), false, "optional")
    const second = html.match(/<input\b[^>]*\bname="answer-2"[^>]*>/)?.[0] ??
      ""
    assert(!/\brequired\b/.test(second), second)
    assert(second.includes('maxlength="200"'), second)
    assert(html.includes('id="f-answer-2-hint"'), "optional one is marked")
    assert(
      html.indexOf('name="notes"') < html.indexOf('name="answer-1"') &&
        html.indexOf('name="answer-2"') < html.indexOf('type="submit"'),
      "after Notes, before the submit button",
    )
  })
}

Deno.test("BookingForm without questions renders exactly as before", () => {
  const before = render("")
  assertEquals(render("", { bookingFields: [] }), before)
  assert(!before.includes("answer-"), "no question field")
})

Deno.test("BookingForm shows a server message about a question under it", () => {
  const html = render("", {
    bookingFields: QUESTIONS,
    fieldError: { field: "answer-1", message: "Enter an answer." },
  })
  const input = html.match(/<input\b[^>]*\bname="answer-1"[^>]*>/)?.[0] ?? ""
  assert(/\bautofocus\b/.test(input), input)
  assert(html.includes('id="f-answer-1-error"'), "error under the field")
})

// lib/book.ts reads the honeypot from the form field `website`; a
// rename here would silently switch the bot trap off.
for (const base of ["", "/embed"]) {
  Deno.test(`BookingForm on ${base || "/"}: the honeypot is a hidden, untabbable input named website`, () => {
    const html = render(base)
    const wrapper = html.match(
      /<div[^>]*aria-hidden="true"[^>]*>\s*<label>[^<]*<input[^>]*name="website"[^>]*>/,
    )
    assert(wrapper, "expected an aria-hidden wrapper around name=website")
    assert(/tabindex="-1"/i.test(wrapper[0]))
    assertEquals(html.match(/name="website"/g)?.length, 1)
  })
}

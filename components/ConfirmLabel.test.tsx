// mig#148 — the confirm button's "UTC-5" never breaks over two lines.

import { assertEquals } from "@std/assert"
import { renderToString } from "preact-render-to-string"
import { ConfirmLabel } from "./ConfirmLabel.tsx"

const render = (label: string) => renderToString(<ConfirmLabel label={label} />)

// One outer span: the button is a flex container, and a bare text node
// next to the offset's span would become two flex items side by side.
Deno.test("the confirm label keeps its UTC offset on one line, inside one span", () => {
  assertEquals(
    render("Confirm — Thu, 10 Dec, 05:00, New York, UTC-5"),
    `<span>Confirm — Thu, 10 Dec, 05:00, New York, <span class="whitespace-nowrap">UTC-5</span></span>`,
  )
  assertEquals(
    render("Confirm — Thu, 10 Dec, 15:30, Kolkata, UTC+5:30"),
    `<span>Confirm — Thu, 10 Dec, 15:30, Kolkata, <span class="whitespace-nowrap">UTC+5:30</span></span>`,
  )
})

Deno.test("a confirm label without an offset renders as plain text", () => {
  assertEquals(render("Confirm — 11:00"), "<span>Confirm — 11:00</span>")
  assertEquals(
    render("Confirm — Thu, 10 Dec, 10:00, UTC"),
    "<span>Confirm — Thu, 10 Dec, 10:00, UTC</span>",
  )
})

// mig#126: the details a guest typed survive a form the server sends back.

import { assertEquals } from "@std/assert"
import { forgetDetails, loadDetails, saveDetails } from "./booking-draft.ts"

function form(fields: Record<string, string>): FormData {
  const data = new FormData()
  for (const [key, value] of Object.entries(fields)) data.set(key, value)
  return data
}

Deno.test("the typed name, email, notes and answers come back, and nothing else", () => {
  saveDetails(form({
    name: "Jane Visitor",
    email: "jane@example.com",
    notes: "About the launch",
    "answer-0": "Acme",
    website: "bot text",
    date: "2027-01-04",
    slot: "09:00",
    guestTz: "Europe/Berlin",
  }))
  try {
    assertEquals(loadDetails(), {
      name: "Jane Visitor",
      email: "jane@example.com",
      notes: "About the launch",
      "answer-0": "Acme",
    })
  } finally {
    forgetDetails()
  }
})

Deno.test("forgetting the details leaves nothing to load", () => {
  saveDetails(form({ name: "Jane Visitor", email: "jane@example.com" }))
  forgetDetails()
  assertEquals(loadDetails(), {})
})

Deno.test("a stored value that is not the saved shape loads as nothing", () => {
  sessionStorage.setItem("mig:booking-details", "not json")
  try {
    assertEquals(loadDetails(), {})
  } finally {
    forgetDetails()
  }
})

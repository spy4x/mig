// The host's own questions on the booking form (BOOKING_FIELDS, mig#132).
// Plain values only: the booking form and its submit island import this
// file, and arktype must stay out of the island's bundle. The schema is
// in lib/config.ts, the answer check in lib/validators.ts.

/** One question the host asks on the booking form. */
export interface BookingField {
  /** The question, shown as the field's label. */
  label: string
  /** The form refuses a booking that leaves it empty. */
  required: boolean
  /** The most characters the answer may hold. */
  maxLength: number
}

/** A field's `maxLength` when the setting gives none. */
export const DEFAULT_ANSWER_MAX_LENGTH = 200
/** The longest answer a field may allow, the notes' own limit. */
export const ANSWER_MAX_LENGTH_LIMIT = 500
/** The most questions BOOKING_FIELDS may list. */
export const MAX_BOOKING_FIELDS = 10
/** The longest label a question may have. */
export const LABEL_MAX_LENGTH = 100

/** The form field name of the question at `index` (0-based): "answer-1"
 *  for the first. */
export function answerFieldName(index: number): `answer-${number}` {
  return `answer-${index + 1}`
}

/** The index of the question an `answer-N` field name stands for, when
 *  there are `count` questions; `null` for any other name. */
export function answerFieldIndex(name: string, count: number): number | null {
  const m = /^answer-([1-9]\d?)$/.exec(name)
  if (!m) return null
  const index = Number(m[1]) - 1
  return index < count ? index : null
}

/** The zone's offset at the end of a confirm label, e.g. "UTC-5" or "UTC+5:30". */
const OFFSET = /UTC[+-]\d{1,2}(?::\d{2})?$/

/** The confirm button's text with its trailing "UTC±N" kept on one line:
 *  a narrow phone otherwise breaks "UTC-5" after the hyphen (mig#148).
 *  One outer span, because the button lays its children out as flex
 *  items and would set a bare text node and the offset side by side. */
export function ConfirmLabel({ label }: { label: string }) {
  const offset = label.match(OFFSET)?.[0]
  if (!offset) return <span>{label}</span>
  return (
    <span>
      {label.slice(0, -offset.length)}
      <span class="whitespace-nowrap">{offset}</span>
    </span>
  )
}

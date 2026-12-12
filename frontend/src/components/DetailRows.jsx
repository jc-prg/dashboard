// Label/value rows of the details dialog, grouped in sections. Values sit left-aligned in a common
// second column (like a table), so the groups of all sheets line up.

export const ROW_GRID = 'grid grid-cols-[minmax(7rem,38%)_1fr] gap-x-4'

// A row is left out when it has no value (unless `always`, which shows a dash)
export function Row({ label, value, warn, title, always = false }) {
  if (value == null || value === '') {
    if (!always) return null
  }
  return (
    <div title={title} className={`${ROW_GRID} items-start py-1.5 border-b border-gray-100 dark:border-gray-700 last:border-0`}>
      <span className="text-xs text-gray-500 dark:text-gray-400">{label}</span>
      <span className={`text-xs font-medium break-words min-w-0 ${warn ? 'text-amber-600 dark:text-amber-400' : 'text-gray-900 dark:text-white'}`}>
        {value ?? <span className="text-gray-400 dark:text-gray-600">—</span>}
      </span>
    </div>
  )
}

// Heading + rows; `aside` is shown right of the heading (e.g. when the values were measured).
// Sections whose children are all empty rows still render their heading, so callers only
// render a section when it has content.
export function Section({ id, title, aside, children }) {
  return (
    <section id={id} className="pt-3 first:pt-1">
      <div className="flex items-baseline justify-between gap-2 pb-1 border-b border-gray-200 dark:border-gray-700">
        <h3 className="text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">{title}</h3>
        {aside && <span className="text-[11px] text-gray-400 dark:text-gray-500">{aside}</span>}
      </div>
      {children}
    </section>
  )
}

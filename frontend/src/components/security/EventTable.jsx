import { useEffect, useState } from 'react'
import { securityGet } from '../../hooks/useSecurity'
import { SEVERITIES, SeverityBadge, IpLink, formatTime, Empty } from './format'

// The ip filter also takes keywords (German and English): intern/internal, extern/external, router
export const IP_KEYWORDS = { intern: 'lan,loopback', extern: 'wan', router: 'router' }
const IP_ALIASES = { internal: 'intern', external: 'extern' }

export function ipKeyword(value) {
  const v = String(value || '').trim().toLowerCase()
  return IP_KEYWORDS[v] ? v : IP_ALIASES[v] || null
}

// "e" -> "xtern": the rest of the first keyword the input is a prefix of (case-insensitive)
export function ipSuggestion(value) {
  const v = String(value || '').toLowerCase()
  if (!v || !/^[a-z]+$/.test(v)) return ''
  const hit = Object.keys(IP_KEYWORDS).find(k => k.startsWith(v) && k !== v)
  return hit ? hit.slice(v.length) : ''
}

function query(filters, cursor) {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(filters)) {
    if (!v) continue
    if (k === 'severity' && v.startsWith('>=')) { p.set('min_severity', v.slice(2)); continue }
    if (k === 'src_ip') {
      const kw = ipKeyword(v)
      if (kw) p.set('ip_scope', IP_KEYWORDS[kw])
      else if (!ipSuggestion(v)) p.set('src_ip', v)     // a keyword being typed filters nothing yet
      continue
    }
    p.set(k, v)
  }
  p.set('limit', '100')
  if (cursor) p.set('cursor', cursor)
  return `/events?${p}`
}

// Events of the same request (proxy line + app event share the X-Request-ID of the proxy)
function RelatedEvents({ token, e }) {
  const [related, setRelated] = useState(null)
  useEffect(() => {
    let active = true
    securityGet(token, `/events?request_id=${encodeURIComponent(e.request_id)}&limit=20`)
      .then(d => active && setRelated(d.available === false ? [] : (d.events || []).filter(x => x.id !== e.id)))
      .catch(() => active && setRelated([]))
    return () => { active = false }
  }, [token, e.id, e.request_id])
  if (!related?.length) return null
  return (
    <div className="mx-4 mb-1 text-xs">
      <p className="text-gray-500 dark:text-gray-400 mb-0.5">Same request ({related.length} more event{related.length === 1 ? '' : 's'}):</p>
      {related.map(r => (
        <div key={r.id} className="flex flex-wrap gap-x-3 font-mono text-gray-600 dark:text-gray-300">
          <span className="text-gray-400">{formatTime(r.ts)}</span>
          <SeverityBadge severity={r.severity} />
          <span>{r.source}/{r.app}</span>
          <span>{r.event}</span>
          {r.user && <span>{r.user}</span>}
          {r.status && <span>{r.status}</span>}
          {r.msg && <span className="truncate">{r.msg}</span>}
        </div>
      ))}
    </div>
  )
}

// One event: summary row, a click shows events of the same request and the full JSON.
// Also used for the events of an alert (AlertDetail).
export function EventRow({ e, onIp, token }) {
  const [open, setOpen] = useState(false)
  const hasDetail = e.user || e.vhost || e.path || e.msg || e.status
  // From md up one row with fixed columns. Narrower (phones) the columns don't fit, so the row
  // wraps: time · severity · event / app · ip / details - nothing is cut off or overflows.
  return (
    <div className="border-b border-gray-100 dark:border-gray-700 last:border-0">
      <button onClick={() => setOpen(o => !o)}
        className="w-full text-left px-4 py-1.5 flex flex-wrap md:flex-nowrap items-center gap-x-3 gap-y-0.5 text-xs hover:bg-gray-50 dark:hover:bg-gray-700/40">
        <span className="text-gray-400 md:w-32 shrink-0 font-mono">{formatTime(e.ts)}</span>
        <SeverityBadge severity={e.severity} className="w-16 text-center shrink-0" />
        <span className="flex-1 min-w-0 md:flex-none md:w-36 md:shrink-0 font-mono text-gray-800 dark:text-gray-200 truncate">{e.event}</span>
        <span aria-hidden="true" className="basis-full h-0 md:hidden" />
        <span className="max-w-[45%] md:max-w-none md:w-24 shrink-0 text-gray-500 truncate">{e.app}</span>
        <span className="min-w-0 md:w-32 md:shrink-0 truncate"><IpLink ip={e.src_ip} scope={e.ip_scope} onIp={onIp} /></span>
        {hasDetail && (
          <span className="basis-full md:basis-auto md:flex-1 min-w-0 truncate font-mono text-gray-600 dark:text-gray-400">
            {e.user && <span className="text-gray-800 dark:text-gray-200">{e.user} </span>}
            {e.vhost && <span className="text-gray-400">{e.vhost}</span>}{e.path || (e.msg && ` ${e.msg}`)}
            {e.status && <span className="text-gray-400"> {e.status}</span>}
          </span>
        )}
        {e.data?.dup_of && <span className="shrink-0 text-gray-400" title="same request as an app event">dup</span>}
      </button>
      {open && e.request_id && <RelatedEvents token={token} e={e} />}
      {open && (
        <pre className="mx-4 mb-2 px-3 py-2 bg-gray-100 dark:bg-gray-900 text-xs text-gray-700 dark:text-gray-300 rounded overflow-x-auto whitespace-pre-wrap break-words">
          {JSON.stringify(e, null, 2)}
        </pre>
      )}
    </div>
  )
}

const input = 'text-xs px-2 py-1 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-white'

// ip input with inline completion of the keywords: the rest is shown in grey, <Tab> accepts it
function IpFilter({ value, onChange }) {
  const rest = ipSuggestion(value)
  const kw = ipKeyword(value)
  return (
    <span id="security-events-ip-filter" className="relative inline-block w-44">
      <input id="security-events-ip-input" aria-label="IP" placeholder="ip, intern, extern, router" value={value}
        title="IP address, or intern / extern / router (Tab completes)"
        onChange={e => onChange(e.target.value.trim())}
        onKeyDown={e => { if (e.key === 'Tab' && !e.shiftKey && rest) { e.preventDefault(); onChange(value + rest) } }}
        className={`${input} w-full ${kw ? 'font-semibold' : ''}`} />
      {rest && (
        <span aria-hidden="true" data-testid="ip-suggestion"
          className="pointer-events-none absolute inset-0 px-2 py-1 text-xs border border-transparent whitespace-pre overflow-hidden">
          <span className="invisible">{value}</span><span className="text-gray-400">{rest}</span>
        </span>
      )}
    </span>
  )
}

// Filterable event list with cursor paging ("load more"). Refreshes the first page every 15 s.
export default function EventTable({ token, initial = {}, onIp }) {
  const [filters, setFilters] = useState({ range: '24h', severity: '', app: '', event: '', src_ip: '', q: '', ...initial })
  const [pages, setPages] = useState({ events: [], next: null, error: null, loading: true })

  useEffect(() => {
    let active = true
    const load = () => securityGet(token, query(filters))
      .then(d => active && setPages({ events: d.available === false ? [] : d.events, next: d.next_cursor ?? null, error: d.available === false ? d.reason : null, loading: false }))
      .catch(err => active && setPages(p => ({ ...p, error: err.message, loading: false })))
    setPages(p => ({ ...p, loading: true }))
    const t = setTimeout(load, 250)      // debounce typing
    const id = setInterval(load, 15000)
    return () => { active = false; clearTimeout(t); clearInterval(id) }
  }, [token, filters])

  async function more() {
    const d = await securityGet(token, query(filters, pages.next))
    setPages(p => ({ ...p, events: [...p.events, ...d.events], next: d.next_cursor ?? null }))
  }

  const set = (k, v) => setFilters(f => ({ ...f, [k]: v }))
  return (
    <div id="security-events">
      <div id="security-events-filter" className="px-4 py-2 flex flex-wrap gap-2 border-b border-gray-100 dark:border-gray-700">
        {filters.from || filters.to ? (
          <span className={`${input} inline-flex items-center gap-1`}>
            {formatTime(filters.from)} – {formatTime(filters.to)}
            <button id="security-events-clear-window-btn" aria-label="Remove time window" onClick={() => setFilters(f => ({ ...f, from: '', to: '', range: '24h' }))}
              className="text-gray-400 hover:text-gray-700 dark:hover:text-gray-200">✕</button>
          </span>
        ) : (
          <select id="security-events-range-select" aria-label="Period" value={filters.range} onChange={e => set('range', e.target.value)} className={input}>
            {['1h', '24h', '7d', '30d', ''].map(r => <option key={r} value={r}>{r || 'all'}</option>)}
          </select>
        )}
        <select id="security-events-severity-select" aria-label="Severity" value={filters.severity} onChange={e => set('severity', e.target.value)} className={input}>
          <option value="">all severities</option>
          {SEVERITIES.map(s => <option key={s} value={s}>{s}</option>)}
          <optgroup label="at least">
            {['low', 'medium', 'high'].map(s => <option key={`>=${s}`} value={`>=${s}`}>≥ {s}</option>)}
          </optgroup>
        </select>
        <input id="security-events-event-input" aria-label="Event" placeholder="event (e.g. http.)" title="Event name or its beginning, e.g. auth. or http.scan" value={filters.event} onChange={e => set('event', e.target.value.trim())} className={`${input} w-40`} />
        <input id="security-events-app-input" aria-label="App" placeholder="app" title="App name or its beginning" value={filters.app} onChange={e => set('app', e.target.value.trim())} className={`${input} w-24`} />
        <IpFilter value={filters.src_ip} onChange={v => set('src_ip', v)} />
        <input id="security-events-search-input" aria-label="Search" placeholder="search path, user, message…" value={filters.q} onChange={e => set('q', e.target.value)} className={`${input} flex-1 min-w-[10rem]`} />
      </div>
      {pages.error && <p id="security-events-error" className="px-4 py-2 text-xs text-red-600">{pages.error}</p>}
      {!pages.loading && !pages.events.length && <Empty>No events match.</Empty>}
      {pages.events.map(e => <EventRow key={e.id} e={e} onIp={onIp} token={token} />)}
      {pages.next && (
        <div className="text-center py-3">
          <button id="security-events-load-more-btn" onClick={more} className="text-sm text-blue-600 dark:text-blue-400">Load more</button>
        </div>
      )}
    </div>
  )
}

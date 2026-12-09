import { useEffect, useState } from 'react'
import { securityGet } from '../../hooks/useSecurity'
import { SEVERITIES, SeverityBadge, IpLink, formatTime, Empty } from './format'

function query(filters, cursor) {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(filters)) if (v) p.set(k, v)
  p.set('limit', '100')
  if (cursor) p.set('cursor', cursor)
  return `/events?${p}`
}

function EventRow({ e, onIp }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="border-b border-gray-100 dark:border-gray-700 last:border-0">
      <button onClick={() => setOpen(o => !o)} className="w-full text-left px-4 py-1.5 flex items-center gap-3 text-xs hover:bg-gray-50 dark:hover:bg-gray-700/40">
        <span className="text-gray-400 w-32 shrink-0 font-mono">{formatTime(e.ts)}</span>
        <SeverityBadge severity={e.severity} className="w-16 text-center shrink-0" />
        <span className="w-36 shrink-0 font-mono text-gray-800 dark:text-gray-200 truncate">{e.event}</span>
        <span className="w-24 shrink-0 text-gray-500 truncate">{e.app}</span>
        <span className="w-32 shrink-0 truncate"><IpLink ip={e.src_ip} onIp={onIp} /></span>
        <span className="flex-1 min-w-0 truncate font-mono text-gray-600 dark:text-gray-400">
          {e.user && <span className="text-gray-800 dark:text-gray-200">{e.user} </span>}
          {e.vhost && <span className="text-gray-400">{e.vhost}</span>}{e.path || (e.msg && ` ${e.msg}`)}
          {e.status && <span className="text-gray-400"> {e.status}</span>}
        </span>
      </button>
      {open && (
        <pre className="mx-4 mb-2 px-3 py-2 bg-gray-100 dark:bg-gray-900 text-xs text-gray-700 dark:text-gray-300 rounded overflow-x-auto whitespace-pre-wrap break-words">
          {JSON.stringify(e, null, 2)}
        </pre>
      )}
    </div>
  )
}

const input = 'text-xs px-2 py-1 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-white'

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
    <div>
      <div className="px-4 py-2 flex flex-wrap gap-2 border-b border-gray-100 dark:border-gray-700">
        {filters.from || filters.to ? (
          <span className={`${input} inline-flex items-center gap-1`}>
            {formatTime(filters.from)} – {formatTime(filters.to)}
            <button aria-label="Remove time window" onClick={() => setFilters(f => ({ ...f, from: '', to: '', range: '24h' }))}
              className="text-gray-400 hover:text-gray-700 dark:hover:text-gray-200">✕</button>
          </span>
        ) : (
          <select aria-label="Period" value={filters.range} onChange={e => set('range', e.target.value)} className={input}>
            {['1h', '24h', '7d', '30d', ''].map(r => <option key={r} value={r}>{r || 'all'}</option>)}
          </select>
        )}
        <select aria-label="Severity" value={filters.severity} onChange={e => set('severity', e.target.value)} className={input}>
          <option value="">all severities</option>
          {SEVERITIES.map(s => <option key={s} value={s}>{s}</option>)}
        </select>
        <input aria-label="App" placeholder="app" value={filters.app} onChange={e => set('app', e.target.value.trim())} className={`${input} w-24`} />
        <input aria-label="Event" placeholder="event (e.g. http.scan)" value={filters.event} onChange={e => set('event', e.target.value.trim())} className={`${input} w-40`} />
        <input aria-label="IP" placeholder="ip" value={filters.src_ip} onChange={e => set('src_ip', e.target.value.trim())} className={`${input} w-32`} />
        <input aria-label="Search" placeholder="search path, user, message…" value={filters.q} onChange={e => set('q', e.target.value)} className={`${input} flex-1 min-w-[10rem]`} />
      </div>
      {pages.error && <p className="px-4 py-2 text-xs text-red-600">{pages.error}</p>}
      {!pages.loading && !pages.events.length && <Empty>No events match.</Empty>}
      {pages.events.map(e => <EventRow key={e.id} e={e} onIp={onIp} />)}
      {pages.next && (
        <div className="text-center py-3">
          <button onClick={more} className="text-sm text-blue-600 dark:text-blue-400">Load more</button>
        </div>
      )}
    </div>
  )
}

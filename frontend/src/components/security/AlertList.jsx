import { useState } from 'react'
import { useSecurityGet, securityPost } from '../../hooks/useSecurity'
import { SeverityBadge, formatTime, Empty } from './format'

const FILTERS = [['open', 'Open'], ['acked', 'Acknowledged'], ['resolved', 'Resolved'], ['all', 'All']]
// Lists whose alerts can be acknowledged / resolved together
const SELECTABLE = ['open', 'acked']
const DONE = { ack: 'acknowledged', resolve: 'resolved' }

export default function AlertList({ token, onAlert }) {
  const [status, setStatus] = useState('open')
  const { data, reload } = useSecurityGet(token, `/alerts?status=${status}&limit=200`, { interval: 15000 })
  const alerts = data?.alerts || []
  const [selected, setSelected] = useState(() => new Set())
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState(null) // { text, error }

  const selectable = SELECTABLE.includes(status)
  // only alerts still in the list count (others were changed meanwhile, e.g. in the detail view)
  const selectedIds = alerts.filter(a => selected.has(a.id)).map(a => a.id)
  const allSelected = alerts.length > 0 && selectedIds.length === alerts.length

  function changeFilter(id) {
    setStatus(id)
    setSelected(new Set())
    setResult(null)
  }

  function toggle(id) {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function act(action) {
    setBusy(true)
    setResult(null)
    try {
      const { changed = [], failed = [] } = await securityPost(token, `/alerts/${action}`, { ids: selectedIds, note: note.trim() || undefined })
      const n = changed.length
      setResult({
        text: `${n} alert${n === 1 ? '' : 's'} ${DONE[action]}` +
          (failed.length ? ` – ${failed.length} not changed (${[...new Set(failed.map(f => f.error))].join(', ')})` : ''),
        error: failed.length > 0,
      })
      setSelected(new Set())
      setNote('')
      reload()
    } catch (err) {
      setResult({ text: err.message, error: true })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div id="security-alerts">
      <div id="security-alerts-filter" className="px-4 py-2 flex gap-1 border-b border-gray-100 dark:border-gray-700">
        {FILTERS.map(([id, label]) => (
          <button key={id} id={`security-alerts-filter-${id}-btn`} onClick={() => changeFilter(id)}
            className={`px-2.5 py-1 text-xs rounded-full ${status === id ? 'bg-gray-800 text-white dark:bg-gray-200 dark:text-gray-900' : 'text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700'}`}>
            {label}
          </button>
        ))}
      </div>
      {selectable && alerts.length > 0 && (
        <div id="security-alerts-bulk-bar" className="px-4 py-2 flex flex-wrap items-center gap-2 border-b border-gray-100 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/40">
          <label className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-300 mr-1 cursor-pointer">
            <input id="security-alerts-select-all-checkbox" type="checkbox" checked={allSelected} disabled={busy}
              ref={el => { if (el) el.indeterminate = selectedIds.length > 0 && !allSelected }}
              onChange={() => setSelected(allSelected ? new Set() : new Set(alerts.map(a => a.id)))} />
            {selectedIds.length ? `${selectedIds.length} selected` : 'Select all'}
          </label>
          {selectedIds.length > 0 && (
            <>
              <input id="security-alerts-note-input" value={note} onChange={e => setNote(e.target.value)} placeholder="Note (optional)" maxLength={500}
                className="flex-1 min-w-[10rem] text-sm px-2 py-1 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-white" />
              {status === 'open' && (
                <button id="security-alerts-ack-btn" disabled={busy} onClick={() => act('ack')} className="text-sm px-3 py-1 rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50">✓ Acknowledge</button>
              )}
              <button id="security-alerts-resolve-btn" disabled={busy} onClick={() => act('resolve')} className="text-sm px-3 py-1 rounded border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-white dark:hover:bg-gray-700 disabled:opacity-50">Resolve</button>
            </>
          )}
        </div>
      )}
      {result && (
        <p id="security-alerts-result" role="status" className={`px-4 py-1.5 text-xs border-b border-gray-100 dark:border-gray-700 ${result.error ? 'text-red-600 dark:text-red-400' : 'text-gray-600 dark:text-gray-300'}`}>
          {result.text}
        </p>
      )}
      {!alerts.length && <Empty>{status === 'open' ? 'No open alerts.' : 'No alerts.'}</Empty>}
      {alerts.map(a => (
        <div key={a.id} className={`flex items-stretch border-b border-gray-100 dark:border-gray-700 ${selected.has(a.id) ? 'bg-blue-50/60 dark:bg-blue-950/30' : ''}`}>
          {selectable && (
            <label className="flex items-start pl-4 pr-1 pt-3 cursor-pointer">
              <input type="checkbox" aria-label={`Select alert #${a.id}`} checked={selected.has(a.id)} disabled={busy} onChange={() => toggle(a.id)} />
            </label>
          )}
          <button onClick={() => onAlert(a.id)}
            className={`flex-1 min-w-0 text-left ${selectable ? 'pl-2' : 'pl-4'} pr-4 py-2.5 flex items-start gap-3 hover:bg-gray-50 dark:hover:bg-gray-700/40`}>
            <SeverityBadge severity={a.severity} className="mt-0.5" />
            <span className="flex-1 min-w-0">
              <span className="block text-sm text-gray-900 dark:text-white truncate">{a.title}</span>
              <span className="block text-xs text-gray-500 dark:text-gray-400">
                {a.origin && <span className="mr-1 px-1.5 rounded bg-purple-100 text-purple-800 dark:bg-purple-900/50 dark:text-purple-200">webhook {a.origin}</span>}
                {a.rule_id} · {a.count}× · {formatTime(a.first_ts, { seconds: false })} – {formatTime(a.last_ts, { seconds: false })}
                {a.status !== 'open' && <> · {a.status}{a.acked_by ? ` by ${a.acked_by}` : ''}</>}
              </span>
            </span>
          </button>
        </div>
      ))}
    </div>
  )
}

import { useState } from 'react'
import { useSecurity } from '../hooks/useSecurity'

// Security logging, phase 1: raw data of the proxy security log and the fail2ban status.
// Later phases replace the raw tables with events, alerts and KPIs (concept 06).

function formatTime(iso) {
  if (!iso) return '–'
  return new Date(iso).toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
  })
}

function ago(iso) {
  if (!iso) return 'never'
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000))
  if (s < 60) return `${s} s ago`
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86400)} d ago`
}

function statusColor(status) {
  if (status >= 500) return 'text-red-600 dark:text-red-400'
  if (status === 429 || status === 444) return 'text-orange-600 dark:text-orange-400'
  if (status >= 400) return 'text-yellow-600 dark:text-yellow-400'
  return 'text-gray-500 dark:text-gray-400'
}

function Tile({ label, value, tone = '' }) {
  return (
    <div className="px-3 py-2 rounded-lg bg-gray-50 dark:bg-gray-900/50 min-w-[5.5rem]">
      <div className="text-[11px] uppercase tracking-wide text-gray-400 dark:text-gray-500">{label}</div>
      <div className={`text-lg font-semibold tabular-nums text-gray-900 dark:text-white ${tone}`}>{value}</div>
    </div>
  )
}

function Summary({ stats }) {
  const p = stats.proxy
  const c = p.by_status_class
  return (
    <div className="px-4 py-3 border-b border-gray-200 dark:border-gray-700 space-y-2">
      <div className="flex flex-wrap gap-2">
        <Tile label="lines" value={p.lines} />
        <Tile label="2xx/3xx" value={c['2xx'] + c['3xx']} />
        <Tile label="4xx" value={c['4xx']} tone={c['4xx'] ? 'text-yellow-600 dark:text-yellow-400' : ''} />
        <Tile label="5xx" value={c['5xx']} tone={c['5xx'] ? 'text-red-600 dark:text-red-400' : ''} />
        <Tile label="rate limited" value={p.rate_limited} tone={p.rate_limited ? 'text-orange-600 dark:text-orange-400' : ''} />
        <Tile label="f2b banned" value={stats.f2b.state === 'missing' ? '–' : stats.f2b.banned} />
      </div>
      <p className="text-xs text-gray-500 dark:text-gray-400">
        {p.file.present
          ? <>Proxy log <code>{p.file.path}</code> · last line {ago(p.last_ts)} · counting since {formatTime(p.since)}</>
          : <span className="text-orange-600 dark:text-orange-400">Proxy log <code>{p.file.path}</code> not found{p.file.error ? ` (${p.file.error})` : ''}</span>}
        {p.parse_errors > 0 && <span className="text-red-500"> · {p.parse_errors} invalid lines</span>}
      </p>
    </div>
  )
}

function ProxyRow({ entry }) {
  const [expanded, setExpanded] = useState(false)
  return (
    <div className="border-b border-gray-100 dark:border-gray-700 last:border-0">
      <button
        onClick={() => setExpanded(e => !e)}
        className="w-full text-left px-4 py-1.5 flex items-center gap-3 text-xs font-mono hover:bg-gray-50 dark:hover:bg-gray-700/50"
      >
        <span className="text-gray-400 dark:text-gray-500 w-32 shrink-0">{formatTime(entry.ts)}</span>
        <span className={`w-9 shrink-0 font-semibold ${statusColor(entry.status)}`}>{entry.status}</span>
        <span className="w-32 shrink-0 truncate text-gray-700 dark:text-gray-300" title={entry.src_ip}>{entry.src_ip}</span>
        <span className="w-14 shrink-0 text-gray-500 dark:text-gray-400">{entry.method}</span>
        <span className="flex-1 min-w-0 truncate text-gray-800 dark:text-gray-200" title={`${entry.vhost}${entry.path}`}>
          <span className="text-gray-400 dark:text-gray-500">{entry.vhost}</span>{entry.path}{entry.has_query && <span className="text-gray-400">?…</span>}
        </span>
        {entry.limit_req === 'REJECTED' && <span className="shrink-0 text-orange-600 dark:text-orange-400">limited</span>}
      </button>
      {expanded && (
        <pre className="mx-4 mb-2 px-3 py-2 bg-gray-100 dark:bg-gray-900 text-xs text-gray-700 dark:text-gray-300 rounded overflow-x-auto whitespace-pre-wrap break-words">
          {JSON.stringify(entry, null, 2)}
        </pre>
      )}
    </div>
  )
}

function ProxyTab({ entries, errorsOnly, setErrorsOnly, stats }) {
  return (
    <>
      <div className="px-4 py-2 flex items-center justify-between gap-3 text-xs text-gray-500 dark:text-gray-400 border-b border-gray-100 dark:border-gray-700">
        <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={errorsOnly} onChange={e => setErrorsOnly(e.target.checked)} />
          only status ≥ 400
        </label>
        <span>newest first · query strings removed · {entries.length} shown</span>
      </div>
      {entries.length === 0
        ? <p className="text-center text-sm text-gray-400 dark:text-gray-500 py-10">No log lines yet.</p>
        : entries.map(e => <ProxyRow key={e.seq} entry={e} />)}
      {stats && stats.proxy.top_ips.length > 0 && (
        <div className="px-4 py-3 border-t border-gray-200 dark:border-gray-700 grid sm:grid-cols-2 gap-4 text-xs">
          <TopList title="Top IPs (since start)" items={stats.proxy.top_ips} />
          <TopList title="Top vHosts (since start)" items={stats.proxy.top_vhosts} />
        </div>
      )}
    </>
  )
}

function TopList({ title, items }) {
  return (
    <div>
      <h3 className="font-semibold text-gray-700 dark:text-gray-300 mb-1">{title}</h3>
      {items.map(i => (
        <div key={i.key} className="flex justify-between font-mono text-gray-600 dark:text-gray-400">
          <span className="truncate">{i.key}</span><span className="tabular-nums">{i.count}</span>
        </div>
      ))}
    </div>
  )
}

function F2bTab({ f2b }) {
  if (!f2b) return null
  if (f2b.state === 'missing' || f2b.state === 'invalid') {
    return (
      <div className="px-4 py-8 text-sm text-center text-gray-500 dark:text-gray-400">
        <p>No fail2ban status available ({f2b.state}{f2b.error ? `: ${f2b.error}` : ''}).</p>
        <p className="mt-1 text-xs">Expected at <code>{f2b.path}</code>, written every minute by the host timer
          <code> seclog-f2b-status</code> (proxy repo, <code>host/debian/install.sh</code>).</p>
      </div>
    )
  }
  return (
    <div>
      <p className={`px-4 py-2 text-xs border-b border-gray-100 dark:border-gray-700 ${f2b.state === 'stale' ? 'text-orange-600 dark:text-orange-400' : 'text-gray-500 dark:text-gray-400'}`}>
        Status from {formatTime(f2b.updated_at)} ({ago(f2b.updated_at)}){f2b.state === 'stale' && ' – outdated, is the timer running?'}
        {!f2b.fail2ban_ok && <span className="text-red-500"> · fail2ban: {f2b.error}</span>}
      </p>
      {f2b.jails.length === 0 && <p className="text-center text-sm text-gray-400 dark:text-gray-500 py-10">No jails.</p>}
      {f2b.jails.map(j => (
        <div key={j.name} className="px-4 py-3 border-b border-gray-100 dark:border-gray-700 last:border-0">
          <div className="flex items-center gap-2">
            <span className="font-mono text-sm font-semibold text-gray-900 dark:text-white">{j.name}</span>
            {j.log_only && (
              <span className="text-[11px] px-1.5 py-0.5 rounded bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-300"
                title="banaction = dummy: fail2ban counts and lists, but blocks nothing">
                log only (dummy)
              </span>
            )}
            <span className="ml-auto text-xs text-gray-400 dark:text-gray-500 truncate">{(j.actions || []).join(', ')}</span>
          </div>
          <div className="mt-1 text-xs text-gray-600 dark:text-gray-400 tabular-nums">
            failed {j.currently_failed ?? '–'} now / {j.total_failed ?? '–'} total ·
            {j.log_only ? ' would ban' : ' banned'} {j.currently_banned ?? '–'} now / {j.total_banned ?? '–'} total
          </div>
          {j.banned_ips?.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1">
              {j.banned_ips.map(ip => (
                <span key={ip} className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-red-50 dark:bg-red-900/30 text-red-700 dark:text-red-300">{ip}</span>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}

const TABS = [['proxy', 'Proxy log (raw)'], ['f2b', 'fail2ban']]

export default function SecurityView({ token, onClose }) {
  const [tab, setTab] = useState('proxy')
  const [errorsOnly, setErrorsOnly] = useState(false)
  const sec = useSecurity(token, { minStatus: errorsOnly ? 400 : 0 })

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 dark:bg-black/60 p-2 sm:p-4">
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl w-full max-w-5xl h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200 dark:border-gray-700">
          <h2 className="text-base font-semibold text-gray-900 dark:text-white">
            Security <span className="ml-1 text-xs font-normal text-gray-400 dark:text-gray-500">raw data · phase 1</span>
          </h2>
          <button onClick={onClose} aria-label="Close" className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 text-lg leading-none">✕</button>
        </div>

        {sec.loading && <p className="text-center text-sm text-gray-400 dark:text-gray-500 py-10">Loading…</p>}
        {sec.error && <p className="text-center text-sm text-red-500 py-3">Error: {sec.error}</p>}
        {!sec.loading && !sec.available && (
          <div className="text-center py-10">
            <p className="text-sm font-medium text-orange-600 dark:text-orange-400">seclog not reachable</p>
            {sec.reason && <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">{sec.reason}</p>}
          </div>
        )}

        {!sec.loading && sec.available && sec.stats && (
          <>
            <Summary stats={sec.stats} />
            <div className="flex gap-1 px-4 pt-2 border-b border-gray-200 dark:border-gray-700">
              {TABS.map(([id, label]) => (
                <button
                  key={id}
                  onClick={() => setTab(id)}
                  className={`px-3 py-1.5 text-sm rounded-t ${tab === id
                    ? 'bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-white font-medium'
                    : 'text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-white'}`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="overflow-y-auto flex-1">
              {tab === 'proxy'
                ? <ProxyTab entries={sec.entries} errorsOnly={errorsOnly} setErrorsOnly={setErrorsOnly} stats={sec.stats} />
                : <F2bTab f2b={sec.f2b} />}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

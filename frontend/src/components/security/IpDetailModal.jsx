import { useSecurityGet } from '../../hooks/useSecurity'
import { SeverityBadge, formatTime, CopyButton, Empty } from './format'

// Everything about one ip: events, alerts, fail2ban state, first/last seen.
export default function IpDetailModal({ token, ip, onClose, onAlert }) {
  const { data, error } = useSecurityGet(token, `/ip/${encodeURIComponent(ip)}`)
  return (
    <div id="security-ip-modal" className="safe-modal-overlay fixed inset-0 z-[60] flex items-center justify-center bg-black/40 dark:bg-black/60" onClick={onClose}>
      <div id="security-ip-dialog" className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl w-full max-w-3xl max-h-full sm:max-h-[85dvh] min-h-0 flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="shrink-0 flex items-center justify-between gap-3 px-4 py-3 border-b border-gray-200 dark:border-gray-700">
          <h3 id="security-ip-title" className="font-mono text-base font-semibold text-gray-900 dark:text-white break-all">{ip}</h3>
          <button id="security-ip-close-btn" onClick={onClose} aria-label="Close" className="-m-2 p-2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 text-lg leading-none">✕</button>
        </div>
        <div id="security-ip-body" className="overflow-y-auto overscroll-contain min-h-0 p-4 space-y-4">
          {error && <p className="text-sm text-red-600">{error}</p>}
          {data?.available === false && <p className="text-sm text-orange-600">seclog not reachable</p>}
          {data?.available && (
            <>
              <p className="text-xs text-gray-600 dark:text-gray-300">
                {data.ip_scope || 'unknown'} · {data.total} events · first seen {formatTime(data.first_seen, { seconds: false })} · last seen {formatTime(data.last_seen, { seconds: false })}
              </p>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className={data.banned.length ? 'text-red-600 dark:text-red-400' : 'text-gray-500'}>
                  fail2ban: {data.banned.length ? data.banned.map(b => `${b.jail}${b.log_only ? ' (would ban, log only)' : ''}`).join(', ') : 'not banned'}
                </span>
                <CopyButton id="security-ip-copy-ban-btn" text={`sudo fail2ban-client set nginx-sec-auth banip ${ip}`} label="Copy ban command" />
                <CopyButton id="security-ip-copy-unban-btn" text={`sudo fail2ban-client unban ${ip}`} label="Copy unban command" />
              </div>
              {data.by_event.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {data.by_event.map(b => <span key={b.event} className="text-xs font-mono px-1.5 py-0.5 rounded bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300">{b.event} × {b.n}</span>)}
                </div>
              )}
              {data.alerts.length > 0 && (
                <section id="security-ip-alerts">
                  <h4 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-1">Alerts</h4>
                  {data.alerts.map(a => (
                    <button key={a.id} onClick={() => onAlert(a.id)} className="w-full text-left flex items-center gap-2 py-1 text-sm hover:bg-gray-50 dark:hover:bg-gray-700/40">
                      <SeverityBadge severity={a.severity} />
                      <span className="flex-1 truncate text-gray-800 dark:text-gray-200">{a.title}</span>
                      <span className="text-xs text-gray-400">{a.status}</span>
                    </button>
                  ))}
                </section>
              )}
              <section id="security-ip-events">
                <h4 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-1">Latest events</h4>
                {!data.events.length && <Empty>No events.</Empty>}
                <div className="text-xs font-mono">
                  {data.events.map(e => (
                    <div key={e.id} className="flex flex-wrap md:flex-nowrap gap-x-2 py-0.5">
                      <span className="text-gray-400 md:w-32 shrink-0">{formatTime(e.ts)}</span>
                      <span className="flex-1 min-w-0 md:flex-none md:w-32 md:shrink-0 truncate text-gray-700 dark:text-gray-300">{e.event}</span>
                      <span className="basis-full md:basis-auto md:flex-1 min-w-0 truncate text-gray-500">{[e.app, e.user, e.vhost && `${e.vhost}${e.path || ''}`, e.status, e.msg].filter(Boolean).join(' · ')}</span>
                    </div>
                  ))}
                </div>
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

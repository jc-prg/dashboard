import { useState } from 'react'
import { useSecurityGet, securityPost } from '../../hooks/useSecurity'
import { SeverityBadge, IpLink, formatTime, CopyButton, Empty } from './format'

// Detailed report of one alert - target of the mail link (#security/alert/<id>). The mail only
// carries a summary, so this page shows everything needed for a decision.
const MAIL_STATES = {
  pending: 'pending', suppressed: 'not mailed (below threshold or rule muted)', digest: 'waits for the daily digest',
  digested: 'in the daily digest', quiet: 'held back (quiet hours)', cooldown: 'not mailed (cooldown)',
  storm: 'in the storm summary mail', sent: 'sent', failed: 'failed', off: 'mail alerting off',
}

// Filter for the Events tab: the alert's time window plus its ip (or user) when there is exactly one.
// The alert's severity comes from the detect rule - the single events usually have a lower one.
export function alertEventFilter(alert, ips = [], users = []) {
  const f = { range: '', from: alert.first_ts, to: alert.last_ts }
  if (ips.length === 1) f.src_ip = ips[0].ip
  else if (users.length === 1) f.q = users[0]
  return f
}

export default function AlertDetail({ token, id, onBack, onIp, onEvents }) {
  const { data, error, loading, reload } = useSecurityGet(token, `/alerts/${id}`)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState(null)

  if (loading && !data) return <Empty>Loading…</Empty>
  if (error) {
    return (
      <div className="p-4">
        <p className="text-sm text-red-600 dark:text-red-400">{/not found|404/i.test(error) ? `Alert #${id} not found.` : `Error: ${error}`}</p>
        <button onClick={onBack} className="mt-2 text-sm text-blue-600 dark:text-blue-400">← All alerts</button>
      </div>
    )
  }
  if (!data || data.available === false) return null
  const { alert, events, ips, users, apps, rule } = data

  async function act(action) {
    setBusy(true)
    setActionError(null)
    try {
      await securityPost(token, `/alerts/${id}/${action}`, { note: note.trim() || undefined })
      setNote('')
      reload()
    } catch (err) {
      setActionError(err.message)
    } finally {
      setBusy(false)
    }
  }

  // From sm on (not on smartphones) the summary and the actions stay in place and only the
  // part from "IP addresses" on scrolls; on smartphones the whole page scrolls.
  return (
    <div className="sm:h-full sm:flex sm:flex-col sm:min-h-0">
      <div className="p-4 space-y-4 sm:shrink-0 border-b border-gray-100 dark:border-gray-700">
        <button onClick={onBack} className="text-sm text-blue-600 dark:text-blue-400">← All alerts</button>
        <div>
          <div className="flex items-start gap-2">
            <SeverityBadge severity={alert.severity} className="mt-1" />
            <h3 className="text-base font-semibold text-gray-900 dark:text-white">{alert.title}</h3>
          </div>
          <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
            Alert #{alert.id} · rule <code>{alert.rule_id}</code>{rule?.threshold && ` (≥ ${rule.threshold.count} in ${rule.threshold.window})`} ·
            {' '}{formatTime(alert.first_ts)} – {formatTime(alert.last_ts)} · {alert.count} hit{alert.count === 1 ? '' : 's'} ·
            {' '}status: <strong>{alert.status}</strong>{alert.acked_by && ` by ${alert.acked_by} (${formatTime(alert.acked_at, { seconds: false })})`}
          </p>
          <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
            Mail: <strong>{MAIL_STATES[alert.mail_state] || alert.mail_state}</strong>
            {alert.mail_sent_at && ` (${formatTime(alert.mail_sent_at, { seconds: false })})`}
            {alert.mail_state === 'failed' && alert.mail_error && <span className="text-red-600 dark:text-red-400"> – {alert.mail_error}</span>}
            {alert.mail_state === 'failed' && alert.mail_next_at && ` – next attempt ${formatTime(alert.mail_next_at, { seconds: false })}`}
          </p>
          {alert.note && <p className="mt-1 text-xs text-gray-600 dark:text-gray-300">Note: {alert.note}</p>}
          <p className="mt-1 text-xs text-gray-400">Mail text: “{alert.summary}”</p>
        </div>

        {alert.status !== 'resolved' && (
          <section className="flex flex-wrap items-center gap-2">
            <input value={note} onChange={e => setNote(e.target.value)} placeholder="Note (optional)" maxLength={500}
              className="flex-1 min-w-[12rem] text-sm px-2 py-1.5 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-white" />
            {alert.status === 'open' && (
              <button disabled={busy} onClick={() => act('ack')} className="text-sm px-3 py-1.5 rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50">✓ Acknowledge</button>
            )}
            <button disabled={busy} onClick={() => act('resolve')} className="text-sm px-3 py-1.5 rounded border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50">Resolve</button>
            {actionError && <span className="text-xs text-red-600">{actionError}</span>}
          </section>
        )}
      </div>

      <div className="p-4 space-y-4 sm:flex-1 sm:min-h-0 sm:overflow-y-auto sm:overscroll-contain">
        {ips.length > 0 && (
          <section>
            <h4 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-1">IP addresses</h4>
            {ips.map(ip => (
              <div key={ip.ip} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs py-1">
                <IpLink ip={ip.ip} scope={ip.ip_scope} onIp={onIp} />
                <span className="text-gray-500">{ip.ip_scope} · {ip.n} in this alert · first seen {formatTime(ip.first_seen, { seconds: false })}</span>
                <span className={ip.banned.length ? 'text-red-600 dark:text-red-400' : 'text-gray-500'}>
                  fail2ban: {ip.banned.length ? ip.banned.map(b => `${b.jail}${b.log_only ? ' (would ban, log only)' : ''}`).join(', ') : 'not banned'}
                </span>
                <CopyButton text={`sudo fail2ban-client set nginx-sec-auth banip ${ip.ip}`} label="Copy ban command" />
              </div>
            ))}
          </section>
        )}
        {(users.length > 0 || apps.length > 0) && (
          <p className="text-xs text-gray-600 dark:text-gray-300">
            {users.length > 0 && <>Users: <strong>{users.join(', ')}</strong> · </>}Apps: {apps.join(', ')}
          </p>
        )}

        {rule?.advice && (
          <section className="rounded-lg bg-blue-50 dark:bg-blue-950/40 px-3 py-2">
            <h4 className="text-sm font-semibold text-blue-900 dark:text-blue-200">What to do?</h4>
            <p className="text-sm text-blue-900 dark:text-blue-100 whitespace-pre-line">{rule.advice}</p>
          </section>
        )}

        <section>
          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-1">
            <h4 className="text-sm font-semibold text-gray-700 dark:text-gray-300">Events ({events.length}{alert.count > events.length ? ` of ${alert.count}, samples` : ''})</h4>
            {onEvents && (
              <button onClick={() => onEvents(alertEventFilter(alert, ips, users))} className="text-xs text-blue-600 dark:text-blue-400">
                Show events →
              </button>
            )}
          </div>
          <p className="text-xs text-gray-400 mb-1">The alert severity comes from the rule; the single events usually have a lower one.</p>
          <div className="text-xs font-mono">
            {events.map(e => (
              <div key={e.id} className="flex flex-wrap md:flex-nowrap gap-x-2 py-0.5 border-b border-gray-50 dark:border-gray-700/50">
                <span className="text-gray-400 md:w-32 shrink-0">{formatTime(e.ts)}</span>
                <span className="flex-1 min-w-0 md:flex-none md:w-32 md:shrink-0 text-gray-700 dark:text-gray-300 truncate">{e.event}</span>
                <span className="max-w-[35%] md:max-w-none md:w-20 shrink-0 text-gray-500 truncate">{e.user || e.app}</span>
                <span className="basis-full md:basis-auto md:flex-1 min-w-0 truncate text-gray-600 dark:text-gray-400">{[e.method, e.vhost && e.path ? `${e.vhost}${e.path}` : e.path || e.msg, e.status].filter(Boolean).join(' ')}</span>
                {e.data?.dup_of && <span className="text-gray-400" title="same request as an app event">dup</span>}
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  )
}

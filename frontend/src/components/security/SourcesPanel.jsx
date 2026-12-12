import { useSecurityGet } from '../../hooks/useSecurity'
import { formatTime, ago, Empty } from './format'

const STATE = {
  ok: ['✔', 'text-green-600 dark:text-green-400'],
  silent: ['⚠', 'text-orange-600 dark:text-orange-400'],
  error: ['✖', 'text-red-600 dark:text-red-400'],
  gone: ['⚠', 'text-orange-600 dark:text-orange-400'],
  missing: ['–', 'text-gray-400'],
}

function size(bytes) {
  if (bytes == null) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / 1048576).toFixed(1)} MB`
}

// Inputs with last line, lag and errors, plus rules and fail2ban jails.
export default function SourcesPanel({ token }) {
  const sources = useSecurityGet(token, '/sources', { interval: 10000 })
  const f2b = useSecurityGet(token, '/f2b', { interval: 30000 })
  const d = sources.data
  if (!d || d.available === false) return null
  return (
    <div id="security-sources" className="p-4 space-y-5">
      <section id="security-sources-inputs">
        <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-1">Inputs</h3>
        {d.sources.map(s => {
          const [icon, tone] = STATE[s.state] || STATE.missing
          return (
            <div key={s.path} className="py-1.5 border-b border-gray-100 dark:border-gray-700 last:border-0 text-xs">
              <div className="flex items-center gap-2">
                <span className={`w-4 ${tone}`}>{icon}</span>
                <span className="font-semibold text-gray-800 dark:text-gray-200 w-28 truncate">{s.app}</span>
                <code className="flex-1 truncate text-gray-500">{s.path}</code>
                <span className={`${tone}`}>{s.state === 'missing' ? 'not found' : s.last_line_at ? `last line ${ago(s.last_line_at)}` : 'no data yet'}</span>
              </div>
              <div className="pl-6 text-gray-400">
                {s.normalizer} · {s.lines} lines{s.errors ? ` · ${s.errors} invalid` : ''}{s.present ? ` · ${size(s.size)}` : ''}
                {s.max_silence_s && ` · alarm after ${Math.round(s.max_silence_s / 60)} min silence`}
                {s.error && <span className="text-red-500"> · {s.error}</span>}
              </div>
            </div>
          )
        })}
        <p className="mt-1 text-xs text-gray-400">
          Own WAN IPv4 {d.wan_ip_known ? 'known (hairpin requests count as LAN)' : 'unknown (set SECLOG_WAN_HOST)'}
          {' · '}own IPv6 prefix {d.wan_ip6_known ? `known (/${d.wan_prefix6} counts as LAN)` : 'unknown (AAAA record of SECLOG_WAN_HOST or IPv6 range in SECLOG_LAN_CIDRS)'}
        </p>
      </section>

      <section id="security-sources-rules">
        <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-1">Rules</h3>
        {d.rules.error && <p className="text-xs text-red-600 dark:text-red-400 mb-1">{d.rules.error}</p>}
        <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">Loaded {formatTime(d.rules.loaded_at)} · {d.rules.classify.length} classification rules</p>
        <div className="flex flex-wrap gap-1.5">
          {d.rules.detect.map(r => (
            <span key={r.id} title={r.inactive_reason || r.type}
              className={`text-xs font-mono px-1.5 py-0.5 rounded ${r.active ? 'bg-green-50 text-green-800 dark:bg-green-900/30 dark:text-green-300' : 'bg-gray-100 text-gray-400 dark:bg-gray-700 dark:text-gray-500 line-through'}`}>
              {r.id} <span className="opacity-60">({r.type})</span>
            </span>
          ))}
        </div>
        {(d.learning || []).map(l => (
          <p key={l.id} className="text-xs text-gray-500 dark:text-gray-400 mt-1">
            <code>{l.id}</code>: {l.learning
              ? <>learning until {formatTime(l.learning_until, { seconds: false })} – no alerts yet</>
              : <>active since {formatTime(l.learning_until, { seconds: false })}</>}
            {' '}· {l.known_values} known value{l.known_values === 1 ? '' : 's'}
          </p>
        ))}
      </section>

      <section id="security-sources-f2b">
        <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-1">fail2ban</h3>
        {f2b.data && f2b.data.available !== false && (
          f2b.data.state === 'missing' || f2b.data.state === 'invalid'
            ? <p className="text-xs text-gray-500">No status file ({f2b.data.state}) at <code>{f2b.data.path}</code> – written every minute by the host timer seclog-f2b-status.</p>
            : (
              <>
                <p className={`text-xs ${f2b.data.state === 'stale' ? 'text-orange-600' : 'text-gray-500 dark:text-gray-400'}`}>
                  Status {ago(f2b.data.updated_at)}{f2b.data.state === 'stale' && ' – outdated, is the timer running?'}
                  {!f2b.data.fail2ban_ok && <span className="text-red-500"> · fail2ban: {f2b.data.error}</span>}
                </p>
                {!f2b.data.jails.length && <Empty>No jails.</Empty>}
                {f2b.data.jails.map(j => (
                  <div key={j.name} className="py-1.5 text-xs border-b border-gray-100 dark:border-gray-700 last:border-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-semibold text-gray-800 dark:text-gray-200">{j.name}</span>
                      {j.log_only && <span className="px-1.5 py-0.5 rounded bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-300" title="banaction = dummy">log only (dummy)</span>}
                      <span className="ml-auto text-gray-500 tabular-nums">
                        failed {j.currently_failed ?? '–'}/{j.total_failed ?? '–'} · {j.log_only ? 'would ban' : 'banned'} {j.currently_banned ?? '–'}/{j.total_banned ?? '–'}
                      </span>
                    </div>
                    {j.banned_ips.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {j.banned_ips.map(ip => <span key={ip} className="font-mono px-1.5 py-0.5 rounded bg-red-50 dark:bg-red-900/30 text-red-700 dark:text-red-300">{ip}</span>)}
                      </div>
                    )}
                  </div>
                ))}
              </>
            )
        )}
      </section>
    </div>
  )
}

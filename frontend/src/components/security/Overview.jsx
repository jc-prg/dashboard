import { useSecurityGet } from '../../hooks/useSecurity'
import Timeline from './Timeline'
import { SEVERITIES, TEXT, SeverityBadge, IpLink, formatTime, Empty } from './format'

function Tile({ id, label, value, tone = '', onClick }) {
  const Tag = onClick ? 'button' : 'div'
  return (
    <Tag id={id} onClick={onClick} className={`text-left px-3 py-2 rounded-lg bg-gray-50 dark:bg-gray-900/50 min-w-[6rem] flex-1 ${onClick ? 'hover:bg-gray-100 dark:hover:bg-gray-900' : ''}`}>
      <div className="text-[11px] uppercase tracking-wide text-gray-400 dark:text-gray-500">{label}</div>
      <div className={`text-xl font-semibold tabular-nums text-gray-900 dark:text-white ${tone}`}>{value}</div>
    </Tag>
  )
}

export default function Overview({ token, range, onAlert, onIp, onTab }) {
  const stats = useSecurityGet(token, `/stats?range=${range}`, { interval: 15000 })
  const timeline = useSecurityGet(token, `/timeline?range=${range === '24h' || range === '1h' ? '24h' : range}&bucket=${range === '30d' ? '1d' : '1h'}`, { interval: 60000 })
  const alerts = useSecurityGet(token, '/alerts?status=open&limit=10', { interval: 15000 })
  const s = stats.data
  if (!s || s.available === false) return null

  return (
    <div id="security-overview" className="p-4 space-y-5">
      {s.rules_error && <p className="text-sm text-red-600 dark:text-red-400">Rules: {s.rules_error}</p>}
      <div id="security-overview-tiles" className="flex flex-wrap gap-2">
        {[...SEVERITIES].reverse().map(k => (
          <Tile key={k} id={`security-overview-${k}-tile`} label={k} value={s.events_by_severity[k]} tone={s.events_by_severity[k] && k !== 'info' ? TEXT[k] : ''}
            onClick={() => onTab('events', { severity: k })} />
        ))}
        <Tile id="security-overview-open-alerts-tile" label="open alerts" value={s.alerts_open.total} tone={s.alerts_open.total ? TEXT[s.alerts_open.max_severity] : ''} onClick={() => onTab('alerts')} />
        <Tile id="security-overview-f2b-tile" label={s.f2b.log_only ? 'f2b would ban' : 'f2b bans'} value={s.f2b.state === 'missing' ? '–' : s.f2b.bans_in_range} />
        <Tile id="security-overview-requests-tile" label="requests" value={s.requests.total.toLocaleString()} />
        <Tile id="security-overview-sources-tile" label="sources" value={s.sources.problems ? `${s.sources.problems} ⚠` : 'ok'}
          tone={s.sources.problems ? 'text-orange-600 dark:text-orange-400' : 'text-green-600 dark:text-green-400'} onClick={() => onTab('sources')} />
      </div>

      <section id="security-overview-timeline">
        <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-1">Events per {range === '30d' ? 'day' : 'hour'}</h3>
        {timeline.data?.buckets && <Timeline buckets={timeline.data.buckets} bucket={timeline.data.bucket} />}
      </section>

      <section id="security-overview-open-alerts">
        <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-1">Open alerts</h3>
        {alerts.data?.alerts?.length ? alerts.data.alerts.map(a => (
          <button key={a.id} onClick={() => onAlert(a.id)} className="w-full text-left flex items-center gap-2 py-1.5 border-b border-gray-100 dark:border-gray-700 last:border-0 hover:bg-gray-50 dark:hover:bg-gray-700/40">
            <SeverityBadge severity={a.severity} />
            <span className="flex-1 min-w-0 truncate text-sm text-gray-800 dark:text-gray-200">{a.title}</span>
            <span className="text-xs text-gray-400 tabular-nums">{a.count}× · {formatTime(a.last_ts, { seconds: false })}</span>
          </button>
        )) : <p className="text-sm text-gray-400 dark:text-gray-500">No open alerts.</p>}
      </section>

      <div className="grid sm:grid-cols-2 gap-5">
        <section id="security-overview-top-ips">
          <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-1">Top IPs</h3>
          {s.top_ips.length ? s.top_ips.map(r => (
            <div key={r.ip} className="flex items-center gap-2 text-xs py-0.5">
              <IpLink ip={r.ip} scope={r.ip_scope} onIp={onIp} />
              <span className="text-gray-400">{r.ip_scope}</span>
              {r.banned.length > 0 && <span className="text-red-600 dark:text-red-400" title={r.banned.map(b => b.jail).join(', ')}>⛔ {r.banned[0].log_only ? 'would ban' : 'banned'}</span>}
              <span className="ml-auto tabular-nums text-gray-600 dark:text-gray-400">{r.n}</span>
            </div>
          )) : <Empty>No events in this period.</Empty>}
        </section>
        <section id="security-overview-vhosts">
          <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-1">Requests per vHost</h3>
          {s.top_vhosts.map(v => (
            <div key={v.vhost} className="flex items-center gap-2 text-xs py-0.5 font-mono">
              <span className="truncate text-gray-700 dark:text-gray-300">{v.vhost}</span>
              <span className="ml-auto tabular-nums text-gray-600 dark:text-gray-400">{v.requests}</span>
              <span className="w-14 text-right tabular-nums text-yellow-600 dark:text-yellow-400" title="4xx">{v.e4}</span>
              <span className="w-10 text-right tabular-nums text-red-600 dark:text-red-400" title="5xx">{v.e5}</span>
            </div>
          ))}
        </section>
      </div>
    </div>
  )
}

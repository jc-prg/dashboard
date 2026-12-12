import { useEffect, useState } from 'react'
import { useSecurityGet } from '../hooks/useSecurity'
import Overview from './security/Overview'
import AlertList from './security/AlertList'
import AlertDetail from './security/AlertDetail'
import EventTable from './security/EventTable'
import SourcesPanel from './security/SourcesPanel'
import IpDetailModal from './security/IpDetailModal'
import AlertSettings from './security/AlertSettings'

// Deep links (from mails, P3) - only the hash is used, there is no router:
//   #security              overview          #security/alert/<id>  alert detail
//   #security/alerts       alert list        #security/events      events
//   #security/sources      sources           #security/ip/<ip>     ip details
//   #security/settings     mail alerting settings
export function parseSecurityHash(hash) {
  const parts = String(hash || '').replace(/^#/, '').split('/')
  if (parts[0] !== 'security') return null
  if (parts[1] === 'alert' && /^\d+$/.test(parts[2] || '')) return { tab: 'alerts', alertId: Number(parts[2]) }
  if (parts[1] === 'ip' && parts[2]) return { tab: 'overview', ip: decodeURIComponent(parts[2]) }
  if (['alerts', 'events', 'sources', 'settings'].includes(parts[1])) return { tab: parts[1] }
  return { tab: 'overview' }
}

function toHash({ tab, alertId, ip }) {
  if (alertId) return `#security/alert/${alertId}`
  if (ip) return `#security/ip/${encodeURIComponent(ip)}`
  return tab === 'overview' ? '#security' : `#security/${tab}`
}

const TABS = [['overview', 'Overview'], ['alerts', 'Alerts'], ['events', 'Events'], ['sources', 'Sources'], ['settings', 'Settings']]
const RANGES = ['1h', '24h', '7d', '30d']

export default function SecurityView({ token, onClose }) {
  const [nav, setNav] = useState(() => parseSecurityHash(window.location.hash) || { tab: 'overview' })
  const [range, setRange] = useState('24h')
  const [eventFilter, setEventFilter] = useState({})
  const open = useSecurityGet(token, '/alerts?status=open&limit=500', { interval: 15000 })

  useEffect(() => {
    window.history.replaceState(null, '', toHash(nav))
  }, [nav])

  useEffect(() => {
    const onHash = () => { const n = parseSecurityHash(window.location.hash); if (n) setNav(n) }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const go = (tab, filter) => { if (filter) setEventFilter(filter); setNav({ tab }) }
  const showAlert = id => setNav({ tab: 'alerts', alertId: id })
  const showIp = ip => setNav(n => ({ ...n, ip }))
  const close = () => { window.history.replaceState(null, '', window.location.pathname + window.location.search); onClose() }

  const unavailable = open.unavailable
  const openCount = open.data?.alerts?.length || 0
  const mailFailing = open.data?.mail?.state === 'failing'

  return (
    <div id="security-modal" className="safe-dialog-overlay fixed inset-0 z-50 flex items-center justify-center bg-black/40 dark:bg-black/60">
      <div id="security-dialog" className="safe-dialog-panel bg-white dark:bg-gray-800 sm:rounded-xl shadow-2xl w-full max-w-6xl h-full sm:h-[92dvh] sm:max-h-full min-h-0 flex flex-col overflow-hidden">
        <div id="security-header" className="shrink-0 flex items-center justify-between gap-3 px-4 py-3 border-b border-gray-200 dark:border-gray-700">
          <h2 id="security-title" className="text-base font-semibold text-gray-900 dark:text-white">Security</h2>
          <div className="flex items-center gap-3">
            {nav.tab === 'overview' && (
              <select id="security-range-select" aria-label="Period" value={range} onChange={e => setRange(e.target.value)}
                className="text-xs px-2 py-1 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-white">
                {RANGES.map(r => <option key={r} value={r}>{r}</option>)}
              </select>
            )}
            <button id="security-close-btn" onClick={close} aria-label="Close" className="-m-2 p-2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 text-lg leading-none">✕</button>
          </div>
        </div>

        {unavailable ? (
          <div id="security-unavailable" className="text-center py-16">
            <p className="text-sm font-medium text-orange-600 dark:text-orange-400">seclog not reachable</p>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">{unavailable}</p>
          </div>
        ) : (
          <>
            <div id="security-tabs" role="tablist" className="shrink-0 flex gap-1 px-4 pt-2 border-b border-gray-200 dark:border-gray-700 overflow-x-auto">
              {TABS.map(([id, label]) => (
                <button key={id} id={`security-tab-${id}`} role="tab" aria-selected={nav.tab === id} onClick={() => { setEventFilter({}); setNav({ tab: id }) }}
                  className={`px-3 py-1.5 text-sm rounded-t whitespace-nowrap ${nav.tab === id
                    ? 'bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-white font-medium'
                    : 'text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-white'}`}>
                  {label}{id === 'alerts' && openCount > 0 && ` (${openCount})`}{id === 'settings' && mailFailing && ' ⚠'}
                </button>
              ))}
            </div>
            {mailFailing && nav.tab !== 'settings' && (
              <button id="security-mail-failing-btn" onClick={() => setNav({ tab: 'settings' })}
                className="mx-4 mt-2 px-3 py-1.5 rounded bg-orange-50 dark:bg-orange-950/40 text-left text-xs text-orange-800 dark:text-orange-200">
                ⚠ Mail delivery failing – alerts are not reaching your inbox. Check the SMTP settings (Settings tab).
              </button>
            )}
            <div id="security-panel" className="overflow-y-auto overscroll-contain flex-1 min-h-0">
              {nav.tab === 'overview' && <Overview token={token} range={range} onAlert={showAlert} onIp={showIp} onTab={go} />}
              {nav.tab === 'alerts' && !nav.alertId && <AlertList token={token} onAlert={showAlert} />}
              {nav.tab === 'alerts' && nav.alertId && (
                <AlertDetail key={nav.alertId} token={token} id={nav.alertId} onBack={() => setNav({ tab: 'alerts' })} onIp={showIp}
                  onEvents={filter => go('events', filter)} />
              )}
              {nav.tab === 'events' && <EventTable token={token} initial={eventFilter} onIp={showIp} />}
              {nav.tab === 'sources' && <SourcesPanel token={token} />}
              {nav.tab === 'settings' && <AlertSettings token={token} onAlert={showAlert} />}
            </div>
          </>
        )}
      </div>
      {nav.ip && (
        <IpDetailModal token={token} ip={nav.ip} onClose={() => setNav(n => ({ ...n, ip: undefined }))}
          onAlert={id => setNav({ tab: 'alerts', alertId: id })} />
      )}
    </div>
  )
}

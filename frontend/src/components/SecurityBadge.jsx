import { useState, useRef, useEffect } from 'react'
import { useSecurityGet } from '../hooks/useSecurity'

const COLORS = {
  info: 'bg-gray-400', low: 'bg-blue-500', medium: 'bg-yellow-500', high: 'bg-orange-500', critical: 'bg-red-600',
}
const RANK = { info: 0, low: 1, medium: 2, high: 3, critical: 4 }

// Direct links into the Security view (right click on the badge)
const MENU = [
  ['#security', 'Overview'], ['#security/alerts', 'Alerts'], ['#security/events', 'Events'],
  ['#security/sources', 'Sources'], ['#security/settings', 'Settings'],
]

const PILL = 'flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-semibold'

// Header traffic light: number of open alerts in the color of the highest severity (click: Security > Alerts),
// a green "OK" without open alerts (click: overview), plus a warning when the alert mails fail
// ("Mailversand gestört"). Right click opens a menu with the Security sheets. Hidden while seclog is down.
export default function SecurityBadge({ token, onClick }) {
  const { data } = useSecurityGet(token, '/alerts?status=open&limit=500', { interval: 60000 })
  const [menu, setMenu] = useState(false)
  const ref = useRef(null)

  useEffect(() => {
    if (!menu) return
    const close = e => { if (!ref.current?.contains(e.target)) setMenu(false) }
    const onKey = e => { if (e.key === 'Escape') setMenu(false) }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', onKey)
    }
  }, [menu])

  if (!data || data.available === false) return null
  const alerts = data.alerts || []
  const mailFailing = data.mail?.state === 'failing'
  const max = alerts.reduce((m, a) => (RANK[a.severity] > RANK[m] ? a.severity : m), 'info')

  // Open the Security view on a sheet; assigning the hash fires hashchange, so an already open view switches too
  const open = hash => {
    setMenu(false)
    if (window.location.hash !== hash) window.location.hash = hash
    onClick()
  }
  const onContextMenu = e => { e.preventDefault(); setMenu(true) }

  return (
    <div id="security-badge" ref={ref} className="relative flex items-center gap-1.5" onContextMenu={onContextMenu}>
      {mailFailing && (
        <button id="security-badge-mail-failing-btn" onClick={() => open('#security/settings')} title="Security alert mails could not be sent – check the SMTP settings"
          className="px-2 py-0.5 rounded-full text-xs font-semibold text-orange-800 dark:text-orange-200 bg-orange-100 dark:bg-orange-900/50 hover:bg-orange-200">
          ✉ Mail failing
        </button>
      )}
      {alerts.length > 0 ? (
        <button
          id="security-badge-alerts-btn"
          onClick={() => open('#security/alerts')}
          title={`${alerts.length} open security alert${alerts.length === 1 ? '' : 's'} (highest: ${max}) – right click for more`}
          aria-label={`${alerts.length} open security alerts, highest severity ${max}`}
          className={`${PILL} text-gray-700 dark:text-gray-200 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600`}
        >
          <span className={`w-2.5 h-2.5 rounded-full ${COLORS[max]}`} />
          {alerts.length}
          <span className="uppercase hidden sm:inline">{max}</span>
        </button>
      ) : (
        <button
          id="security-badge-ok-btn"
          onClick={() => open('#security')}
          title="No open security alerts – right click for more"
          aria-label="Security OK, no open alerts"
          className={`${PILL} text-green-800 dark:text-green-200 bg-green-50 dark:bg-green-900/40 hover:bg-green-100 dark:hover:bg-green-900/70`}
        >
          <span className="w-2.5 h-2.5 rounded-full bg-green-500" />
          OK
        </button>
      )}
      {menu && (
        <div id="security-badge-menu" role="menu" aria-label="Security"
          className="absolute right-0 top-full mt-1.5 w-40 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-lg z-50 py-1">
          {MENU.map(([hash, label]) => (
            <button key={hash} id={`security-badge-menu-${label.toLowerCase()}-btn`} role="menuitem" onClick={() => open(hash)}
              className="w-full text-left px-3 py-1.5 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700">
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

import { useSecurityGet } from '../hooks/useSecurity'

const COLORS = {
  info: 'bg-gray-400', low: 'bg-blue-500', medium: 'bg-yellow-500', high: 'bg-orange-500', critical: 'bg-red-600',
}
const RANK = { info: 0, low: 1, medium: 2, high: 3, critical: 4 }

// Header traffic light: number of open alerts in the color of the highest severity, plus a warning
// when the alert mails fail ("Mailversand gestört"). Hidden while all is quiet or seclog is down.
export default function SecurityBadge({ token, onClick }) {
  const { data } = useSecurityGet(token, '/alerts?status=open&limit=500', { interval: 60000 })
  const alerts = data?.available === false ? [] : (data?.alerts || [])
  const mailFailing = data?.available !== false && data?.mail?.state === 'failing'
  if (!alerts.length && !mailFailing) return null
  const max = alerts.reduce((m, a) => (RANK[a.severity] > RANK[m] ? a.severity : m), 'info')
  const openSettings = () => { window.history.replaceState(null, '', '#security/settings'); onClick() }
  return (
    <>
    {mailFailing && (
      <button onClick={openSettings} title="Security alert mails could not be sent – check the SMTP settings"
        className="px-2 py-0.5 rounded-full text-xs font-semibold text-orange-800 dark:text-orange-200 bg-orange-100 dark:bg-orange-900/50 hover:bg-orange-200">
        ✉ Mail failing
      </button>
    )}
    {alerts.length > 0 && (
    <button
      onClick={onClick}
      title={`${alerts.length} open security alert${alerts.length === 1 ? '' : 's'} (highest: ${max})`}
      aria-label={`${alerts.length} open security alerts, highest severity ${max}`}
      className="flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-semibold text-gray-700 dark:text-gray-200 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600"
    >
      <span className={`w-2.5 h-2.5 rounded-full ${COLORS[max]}`} />
      {alerts.length}
      <span className="uppercase hidden sm:inline">{max}</span>
    </button>
    )}
    </>
  )
}

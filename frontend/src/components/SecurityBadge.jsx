import { useSecurityGet } from '../hooks/useSecurity'

const COLORS = {
  info: 'bg-gray-400', low: 'bg-blue-500', medium: 'bg-yellow-500', high: 'bg-orange-500', critical: 'bg-red-600',
}
const RANK = { info: 0, low: 1, medium: 2, high: 3, critical: 4 }

// Header traffic light: number of open alerts in the color of the highest severity.
// Hidden while there are no open alerts or seclog is not available.
export default function SecurityBadge({ token, onClick }) {
  const { data } = useSecurityGet(token, '/alerts?status=open&limit=500', { interval: 60000 })
  const alerts = data?.available === false ? [] : (data?.alerts || [])
  if (!alerts.length) return null
  const max = alerts.reduce((m, a) => (RANK[a.severity] > RANK[m] ? a.severity : m), 'info')
  return (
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
  )
}

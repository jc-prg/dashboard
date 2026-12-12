// Shared helpers of the Security view: severity colors, time formatting, small UI pieces.

export const SEVERITIES = ['info', 'low', 'medium', 'high', 'critical']

// full class strings (Tailwind only keeps classes it can see literally)
const BADGE = {
  info: 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300',
  low: 'bg-blue-100 text-blue-700 dark:bg-blue-900/50 dark:text-blue-300',
  medium: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/40 dark:text-yellow-300',
  high: 'bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-300',
  critical: 'bg-red-100 text-red-700 dark:bg-red-900/50 dark:text-red-300',
}
export const TEXT = {
  info: 'text-gray-500 dark:text-gray-400',
  low: 'text-blue-600 dark:text-blue-400',
  medium: 'text-yellow-600 dark:text-yellow-400',
  high: 'text-orange-600 dark:text-orange-400',
  critical: 'text-red-600 dark:text-red-400',
}
// chart fills (SVG)
export const FILL = { info: '#9ca3af', low: '#3b82f6', medium: '#eab308', high: '#f97316', critical: '#dc2626' }

export function SeverityBadge({ severity, className = '' }) {
  return (
    <span className={`inline-block px-1.5 py-0.5 rounded text-[11px] font-semibold uppercase tracking-wide ${BADGE[severity] || BADGE.info} ${className}`}>
      {severity}
    </span>
  )
}

export function formatTime(iso, { seconds = true } = {}) {
  if (!iso) return '–'
  return new Date(iso).toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}),
  })
}

export function ago(iso, now = Date.now()) {
  if (!iso) return 'never'
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000))
  if (s < 60) return `${s} s ago`
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86400)} d ago`
}

// ip colour by ip_scope: real external addresses blue, the router (own WAN ip, router LAN address)
// dark green, internal ones (LAN, docker, loopback) grey. Unknown scope counts as external.
const IP_TONE = {
  router: 'text-green-800 dark:text-green-500',
  lan: 'text-gray-400 dark:text-gray-500',
  loopback: 'text-gray-400 dark:text-gray-500',
}
const IP_TITLE = { router: 'router / own WAN ip', lan: 'internal (LAN / docker)', loopback: 'internal (loopback)', wan: 'external' }

export function IpLink({ ip, scope, onIp }) {
  if (!ip) return <span className="text-gray-400">–</span>
  return (
    <button type="button" onClick={e => { e.stopPropagation(); onIp?.(ip) }} title={IP_TITLE[scope] || undefined}
      data-scope={scope || 'unknown'}
      className={`font-mono hover:underline ${IP_TONE[scope] || 'text-blue-600 dark:text-blue-400'}`}>
      {ip}
    </button>
  )
}

export function Empty({ children }) {
  return <p className="text-center text-sm text-gray-400 dark:text-gray-500 py-10">{children}</p>
}

export function CopyButton({ id, text, label = 'Copy' }) {
  async function copy() {
    try { await navigator.clipboard.writeText(text) } catch { window.prompt('Copy:', text) }
  }
  return (
    <button id={id} type="button" onClick={copy}
      className="text-xs px-2 py-1 rounded border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700">
      {label}
    </button>
  )
}

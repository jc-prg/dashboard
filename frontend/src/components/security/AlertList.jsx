import { useState } from 'react'
import { useSecurityGet } from '../../hooks/useSecurity'
import { SeverityBadge, formatTime, Empty } from './format'

const FILTERS = [['open', 'Open'], ['acked', 'Acknowledged'], ['resolved', 'Resolved'], ['all', 'All']]

export default function AlertList({ token, onAlert }) {
  const [status, setStatus] = useState('open')
  const { data } = useSecurityGet(token, `/alerts?status=${status}&limit=200`, { interval: 15000 })
  const alerts = data?.alerts || []
  return (
    <div>
      <div className="px-4 py-2 flex gap-1 border-b border-gray-100 dark:border-gray-700">
        {FILTERS.map(([id, label]) => (
          <button key={id} onClick={() => setStatus(id)}
            className={`px-2.5 py-1 text-xs rounded-full ${status === id ? 'bg-gray-800 text-white dark:bg-gray-200 dark:text-gray-900' : 'text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700'}`}>
            {label}
          </button>
        ))}
      </div>
      {!alerts.length && <Empty>{status === 'open' ? 'No open alerts.' : 'No alerts.'}</Empty>}
      {alerts.map(a => (
        <button key={a.id} onClick={() => onAlert(a.id)}
          className="w-full text-left px-4 py-2.5 flex items-start gap-3 border-b border-gray-100 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700/40">
          <SeverityBadge severity={a.severity} className="mt-0.5" />
          <span className="flex-1 min-w-0">
            <span className="block text-sm text-gray-900 dark:text-white truncate">{a.title}</span>
            <span className="block text-xs text-gray-500 dark:text-gray-400">
              {a.rule_id} · {a.count}× · {formatTime(a.first_ts, { seconds: false })} – {formatTime(a.last_ts, { seconds: false })}
              {a.status !== 'open' && <> · {a.status}{a.acked_by ? ` by ${a.acked_by}` : ''}</>}
            </span>
          </span>
        </button>
      ))}
    </div>
  )
}

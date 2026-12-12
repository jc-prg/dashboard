import { useState, useEffect, useCallback } from 'react'
import WarningBadge, { WarningList } from './WarningBadge'
import { Row, Section, ROW_GRID } from './DetailRows'

const DEFAULT_CHECK_INTERVAL_S = 60


// df -h sizes ("241G", "1.5T", "512M", "20K") -> "241 GB", "1.5 TB", "512 MB", "20 kB"
const DF_UNITS = { K: 'kB', M: 'MB', G: 'GB', T: 'TB', P: 'PB', E: 'EB' }
export function formatDfSize(value) {
  const m = /^([\d.,]+)\s*([KMGTPE])i?B?$/i.exec(String(value ?? '').trim())
  return m ? `${m[1]} ${DF_UNITS[m[2].toUpperCase()]}` : value
}

// Percentage in bold, the amounts in brackets in normal weight
function Amount({ pct, detail }) {
  return <>{pct}{detail && <span className="font-normal"> ({detail})</span>}</>
}

// The backend reports memory as "<n>MB" (Linux /proc/meminfo, macOS vm_stat)
export function formatMemGb(mb) {
  const n = parseInt(mb, 10)
  if (!Number.isFinite(n)) return mb
  const gb = n / 1024
  return `${gb < 10 ? gb.toFixed(1) : Math.round(gb)} GB`
}

function formatGb(bytes) {
  const gb = bytes / 1024 ** 3
  return `${gb < 10 ? gb.toFixed(2) : gb.toFixed(1)} GB`
}

// Size with a fitting unit for the per-entry breakdown (entries are often far below 1 GB)
function formatSize(bytes) {
  const units = ['B', 'kB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++ }
  return `${unit === 0 || value >= 100 ? Math.round(value) : value.toFixed(value >= 10 ? 1 : 2)} ${units[unit]}`
}

// Hover / focus popup listing the subdirectories directly inside a monitored path (largest
// first) and the total of the files directly inside it
function PathBreakdown({ entry }) {
  const rows = entry.children ?? []
  return (
    <div
      role="tooltip"
      className="hidden group-hover:block group-focus-within:block absolute left-0 top-full mt-1 z-20 w-72 max-w-[60vw] max-h-72 overflow-y-auto rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 shadow-xl p-2 text-left"
    >
      <p className="text-[11px] text-gray-400 dark:text-gray-500 px-1 pb-1 mb-1 border-b border-gray-100 dark:border-gray-700 truncate" title={entry.path}>
        Inside {entry.path}
      </p>
      {rows.length === 0 && !entry.filesBytes ? (
        <p className="text-xs text-gray-400 dark:text-gray-500 px-1 py-0.5">Empty</p>
      ) : (
        <table className="w-full text-xs">
          <tbody>
            {rows.map(({ name, usedBytes }) => (
              <tr key={name}>
                <td className="px-1 py-0.5 font-mono text-gray-600 dark:text-gray-300 truncate max-w-[11rem]" title={name}>{name}/</td>
                <td className="px-1 py-0.5 text-right whitespace-nowrap text-gray-900 dark:text-white font-normal">{formatSize(usedBytes)}</td>
              </tr>
            ))}
            {entry.others && (
              <tr>
                <td className="px-1 py-0.5 text-gray-400 dark:text-gray-500 italic">{entry.others.count} more folders</td>
                <td className="px-1 py-0.5 text-right whitespace-nowrap text-gray-400 dark:text-gray-500 font-normal">{formatSize(entry.others.usedBytes)}</td>
              </tr>
            )}
            {entry.filesBytes > 0 && (
              <tr className="border-t border-gray-100 dark:border-gray-700">
                <td className="px-1 pt-1 pb-0.5 text-gray-500 dark:text-gray-400 italic">Files in this folder</td>
                <td className="px-1 pt-1 pb-0.5 text-right whitespace-nowrap text-gray-900 dark:text-white font-normal">{formatSize(entry.filesBytes)}</td>
              </tr>
            )}
          </tbody>
        </table>
      )}
    </div>
  )
}

// Storage used within each monitored path, with a bar towards its limit (if one is set)
function StorageMonitoringList({ monitored, usage, fetchedAt, warnings }) {
  if (monitored.length === 0) return null
  return (
    <Section
      id="item-details-usage-storage-monitoring"
      title="Storage monitoring"
      aside={fetchedAt && <span title="Paths are measured at most every 5 minutes">measured {new Date(fetchedAt).toLocaleTimeString()}</span>}
    >
      {monitored.map(({ path, maxGb }) => {
        const entry = usage.find(u => u.path === path)
        const warning = warnings.find(w => w.type === 'path' && w.path === path)
        const pct = entry && maxGb ? Math.min(100, entry.usedBytes / (maxGb * 1024 ** 3) * 100) : null
        return (
          <div key={path} className="py-1.5 border-b border-gray-100 dark:border-gray-700 last:border-0">
            <div className={`${ROW_GRID} items-center`}>
              <span className="text-xs font-mono text-gray-500 dark:text-gray-400 truncate min-w-0" title={path}>{path}</span>
              <span
                // Focusable so the breakdown also opens on tap (touch devices have no hover)
                tabIndex={entry ? 0 : undefined}
                className={`group relative justify-self-start text-xs font-medium whitespace-nowrap inline-flex items-center gap-1 outline-none ${entry ? 'cursor-help' : ''} ${warning ? 'text-amber-600 dark:text-amber-400' : 'text-gray-900 dark:text-white'}`}
              >
                {warning && <WarningBadge warnings={[warning]} size={12} />}
                {entry
                  ? <>
                      <span className="underline decoration-dotted decoration-gray-400 underline-offset-2">{formatGb(entry.usedBytes)}</span>
                      {maxGb != null && <span className="font-normal text-gray-400 dark:text-gray-500">&nbsp;/ {maxGb} GB</span>}
                      <PathBreakdown entry={entry} />
                    </>
                  : <span className="font-normal text-gray-400 dark:text-gray-500">{fetchedAt ? 'not found' : 'not measured yet'}</span>}
              </span>
            </div>
            {pct != null && (
              <div className="mt-1 h-1 rounded-full bg-gray-100 dark:bg-gray-700 overflow-hidden">
                <div
                  className={`h-full rounded-full ${warning ? 'bg-amber-500' : 'bg-blue-500'}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
            )}
          </div>
        )
      })}
    </Section>
  )
}

// System details of an ssh-server item over SSH (GET api/items/:id/details), refreshed every check
// interval while the details dialog is open. Shared by the Overview (OS, kernel, start) and Usage sheets.
export function useServerDetails(item, token) {
  const enabled = item.managementInfo?.type === 'ssh-server'
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(enabled)
  const [error, setError] = useState(null)
  const [lastFetched, setLastFetched] = useState(null)
  const refreshMs = (item.managementInfo?.checkInterval || DEFAULT_CHECK_INTERVAL_S) * 1000

  const refresh = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`api/items/${item.id}/details`, {
        headers: { Authorization: `Basic ${token}` },
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error(body.error || `HTTP ${res.status}`)
      }
      setData(await res.json())
      setLastFetched(new Date())
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [item.id, token])

  useEffect(() => {
    if (!enabled) return
    refresh()
    const id = setInterval(refresh, refreshMs)
    return () => clearInterval(id)
  }, [enabled, refresh, refreshMs])

  return { enabled, data, loading, error, lastFetched, refresh }
}

// Usage sheet of the details dialog: active warnings, CPU / memory, storage per mount and the
// monitored paths. The labels name the configured warning thresholds. While the server is offline
// or unreachable the last known values are shown with a hint.
export default function ServerUsage({ item, details }) {
  const { data, loading, error, lastFetched, refresh } = details
  const mgmt = item.managementInfo
  const thresholds = mgmt?.storageWarnings ?? []
  const warningOf = (type) => data?.warnings?.find(w => w.type === type)
  const withBadge = (warning, text) => text == null ? null : (
    <span className="inline-flex items-center gap-1">{warning && <WarningBadge warnings={[warning]} size={12} />}{text}</span>
  )

  return (
    <div id="item-details-usage-sheet" className="py-2 flex flex-col">
      {loading && !data && (
        <p className="text-sm text-gray-400 dark:text-gray-500 text-center py-8">Fetching…</p>
      )}
      {error && (
        <p id="item-details-usage-error" className="text-sm text-red-500 text-center py-2">{error}</p>
      )}
      {data && (
        <div>
          {(data.offline || data.stale) && (
            <p
              id="item-details-usage-stale-notice"
              role="status"
              title={data.stale ? data.error : undefined}
              className="mb-2 rounded-md bg-gray-100 dark:bg-gray-700/60 px-2.5 py-1.5 text-xs text-gray-600 dark:text-gray-300"
            >
              {data.offline ? 'The server is offline at the moment' : 'The server could not be reached'}
              {' – showing the last known values'}
              {data.fetchedAt ? ` from ${new Date(data.fetchedAt).toLocaleString()}` : ''}.
            </p>
          )}
          <WarningList warnings={data.warnings} className="pb-2" />
          <Section id="item-details-usage-system" title="CPU & memory">
            <Row
              always
              label={`CPU${mgmt?.cpuWarning ? ` (warn ≥ ${mgmt.cpuWarning}%)` : ''}`}
              value={withBadge(warningOf('cpu'), data.cpuUsage)}
              warn={!!warningOf('cpu')}
            />
            <Row
              always
              label={`Memory${mgmt?.memoryWarning ? ` (warn ≥ ${mgmt.memoryWarning}%)` : ''}`}
              value={data.memUsed && data.memTotal
                ? withBadge(warningOf('memory'), <Amount pct={`${Math.round(parseInt(data.memUsed) / parseInt(data.memTotal) * 100)}%`} detail={`${formatMemGb(data.memUsed)} of ${formatMemGb(data.memTotal)}`} />)
                : null}
              warn={!!warningOf('memory')}
            />
          </Section>
          {data.storageList?.length > 0 && (
            <Section id="item-details-usage-storage" title="Storage">
              {data.storageList.map(({ mount, value }) => {
                const [pct, used, total] = value.split('|')
                const threshold = thresholds.find(t => t.mount === mount)
                const warning = data.warnings?.find(w => w.type === 'storage' && w.mount === mount)
                return (
                  <Row
                    key={mount}
                    label={<><span className="font-mono">{mount}</span>{threshold ? ` (warn ≥ ${threshold.percent}%)` : ''}</>}
                    value={<span className="inline-flex items-center gap-1">{warning && <WarningBadge warnings={[warning]} size={12} />}<span><Amount pct={pct} detail={used && `${formatDfSize(used)}${total ? ` of ${formatDfSize(total)}` : ''}`} /></span></span>}
                    warn={!!warning}
                  />
                )
              })}
            </Section>
          )}
          <StorageMonitoringList
            monitored={mgmt?.storageMonitoring ?? []}
            usage={data.pathUsage ?? []}
            fetchedAt={data.pathUsageFetchedAt}
            warnings={data.warnings ?? []}
          />
        </div>
      )}
      <div className="flex items-center justify-end gap-2 pt-2">
        <span className="text-[11px] text-gray-400 dark:text-gray-500">
          {loading && data ? 'Refreshing…' : lastFetched ? `Updated ${lastFetched.toLocaleTimeString()}` : ''}
        </span>
        <button
          id="item-details-usage-refresh-btn"
          onClick={refresh}
          disabled={loading}
          className="text-sm text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-white disabled:opacity-40 transition-colors"
          title="Refresh now"
          aria-label="Refresh now"
        >
          ↻
        </button>
      </div>
    </div>
  )
}

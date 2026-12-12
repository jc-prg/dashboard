import { useState, useEffect } from 'react'
import ServerUsage, { useServerDetails } from './ServerUsage'
import { Row, Section } from './DetailRows'
import StatusBadge from './StatusBadge'
import ActionButton from './ActionButton'
import { WarningList } from './WarningBadge'
import { OS_LABELS } from '../data/osOptions'
import { CATEGORY_LABELS } from '../data/categories'
import PowerSwitchButton from './PowerSwitchButton'
import ZigbeeSwitchList from './ZigbeeSwitchList'
import PowerChart from './PowerChart'

const MGMT_TYPE_LABELS = { 'ssh-server': 'SSH Server', 'ssh-compose': 'SSH Compose' }

// Used storage of the compose dir, measured on the server (du). null while loading.
function useComposeStorage(item, token) {
  const [storage, setStorage] = useState(null)
  const mgmt = item.managementInfo
  const enabled = mgmt?.type === 'ssh-compose' && !!mgmt.composeDir

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    setStorage(null)
    fetch(`api/items/${item.id}/storage`, { headers: { Authorization: `Basic ${token}` } })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`)
        return body.usedStorage
      })
      .then((value) => { if (!cancelled) setStorage({ value }) })
      .catch((err) => { if (!cancelled) setStorage({ error: err.message }) })
    return () => { cancelled = true }
  }, [enabled, item.id, mgmt?.composeDir, token])

  if (!enabled) return null
  if (!storage) return 'Loading…'
  return storage.value ?? 'Unavailable'
}

const SHEETS = [['overview', 'Overview'], ['usage', 'Usage'], ['power', 'Power']]
const DAY_LABELS = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' }

// Sheets of the details dialog: Usage (memory/storage over SSH) for ssh-servers, Power (plug,
// schedule, consumption) for items with a power switch. Servers and workplaces always get the
// sheet layout; other items without these sheets keep the single overview.
export function detailSheets(item) {
  const sheets = ['overview']
  if (item.managementInfo?.type === 'ssh-server') sheets.push('usage')
  if (item.powerSwitchConfig || item.powerSwitch) sheets.push('power')
  return sheets
}

// Whether the card's icon opens this dialog (instead of the item's url)
export function iconOpensDetails(item) {
  return ['server', 'workplace'].includes(item.category) || item.managementInfo?.type === 'ssh-server'
}

function formatDays(days) {
  if (!Array.isArray(days) || days.length === 7) return 'daily'
  if (days.join() === 'mon,tue,wed,thu,fri') return 'Mon–Fri'
  if (days.join() === 'sat,sun') return 'Sat, Sun'
  return days.map(d => DAY_LABELS[d] ?? d).join(', ')
}

function PowerSheet({ item, token }) {
  const sw = item.powerSwitch
  const cfg = item.powerSwitchConfig
  const schedule = cfg?.schedule ?? []
  const measures = !!sw && (sw.hasPowerHistory || sw.power != null)
  const state = !sw ? null : !sw.available ? 'unavailable' : sw.state === 'ON' ? 'on' : sw.state === 'OFF' ? 'off' : 'unknown'

  return (
    <div id="item-details-power-sheet" className="py-2">
      <Section id="item-details-power-switch" title="Switch">
        <Row label="Plug" value={sw?.device ?? cfg?.device} />
        <Row label="Gateway" value={sw?.gatewayName ?? (cfg ? `${cfg.gatewayId} (not found)` : null)} />
        <Row label="State" value={state} />
        {sw?.power != null && <Row label="Power now" value={`${sw.power} W`} />}
        {item.managementInfo?.type === 'ssh-server' && <Row label="Switching off" value="shuts the server down over SSH first" />}
      </Section>
      <Section id="item-details-power-schedule" title="Schedule">
        {schedule.length === 0
          ? <p className="text-xs text-gray-400 dark:text-gray-500 py-1.5">No scheduled switching</p>
          : (
            <ul id="item-details-power-schedule-list" className="flex flex-col">
              {schedule.map((e, i) => (
                <li key={i} className="grid grid-cols-[minmax(7rem,38%)_1fr] gap-x-4 py-1.5 border-b border-gray-100 dark:border-gray-700 last:border-0 text-xs">
                  <span className="text-gray-500 dark:text-gray-400">
                    <span className="font-mono tabular-nums text-gray-900 dark:text-white">{e.time}</span> · {formatDays(e.days)}
                  </span>
                  <span className={`font-medium ${e.action === 'on' ? 'text-green-700 dark:text-green-400' : 'text-gray-900 dark:text-white'}`}>
                    switch {e.action}
                  </span>
                </li>
              ))}
            </ul>
          )}
      </Section>
      <Section id="item-details-power-consumption" title="Consumption">
        {measures
          ? <PowerChart itemId={item.id} token={token} />
          : <p className="text-xs text-gray-400 dark:text-gray-500 py-1.5">{sw ? 'This plug does not report its power consumption.' : 'The gateway of this plug is not available.'}</p>}
      </Section>
    </div>
  )
}

export default function ItemDetailsModal({ item, token, onAction, onSwitch, onEdit, onClose }) {
  const mgmt = item.managementInfo
  const usedStorage = useComposeStorage(item, token)
  const server = useServerDetails(item, token) // OS / kernel on the Overview, values on the Usage sheet
  const sheets = detailSheets(item)
  const tabbed = sheets.length > 1 || ['server', 'workplace'].includes(item.category)
  const [sheetState, setSheet] = useState('overview')
  const sheet = sheets.includes(sheetState) ? sheetState : 'overview'
  // System values over SSH: "…" while the first request runs, nothing if it failed without data
  const sys = key => server.data?.[key] ?? (server.loading && !server.data ? '…' : null)

  const overview = (
    <div id="item-details-overview-sheet" className="py-2">
      <WarningList warnings={item.warnings} className="py-2" />
      <Section id="item-details-general" title="General">
        <Row label="Category" value={CATEGORY_LABELS[item.category] ?? item.category} />
        <Row label="Description" value={item.description} />
        {item.url && (
          <Row
            label="URL"
            value={(
              <a
                id="item-details-url-link"
                href={item.url}
                target="_blank"
                rel="noopener noreferrer"
                className="font-normal text-blue-600 dark:text-blue-400 hover:underline break-all"
              >
                {item.url}
              </a>
            )}
          />
        )}
        <Row label="Health check" value={item.healthCheck} />
        {item.tags?.length > 0 && (
          <Row
            label="Tags"
            value={(
              <span className="flex flex-wrap gap-1">
                {item.tags.map((tag) => (
                  <span key={tag} className="font-normal bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-400 px-1.5 py-0.5 rounded">
                    {tag}
                  </span>
                ))}
              </span>
            )}
          />
        )}
        {item.securitySources?.length > 0 && <Row label="Security sources" value={item.securitySources.join(', ')} />}
      </Section>

      {mgmt?.type === 'ssh-server' && (
        <Section id="item-details-system" title="System">
          <Row label="OS" value={OS_LABELS[mgmt.os] || mgmt.os} />
          <Row label="OS version" value={sys('distro')} />
          <Row label="Kernel" value={sys('kernel')} />
          <Row label="Started" value={sys('startedAt')} />
        </Section>
      )}

      {mgmt && (
        <Section id="item-details-management" title="Remote management">
          <Row label="Type" value={MGMT_TYPE_LABELS[mgmt.type] ?? mgmt.type} />
          {mgmt.type === 'ssh-server' && (
            <>
              <Row label="Host" value={mgmt.port && mgmt.port !== 22 ? `${mgmt.host}:${mgmt.port}` : mgmt.host} />
              <Row label="User" value={mgmt.user} />
              <Row label="Check interval" value={mgmt.checkInterval ? `${mgmt.checkInterval}s` : null} />
            </>
          )}
          {mgmt.type === 'ssh-compose' && (
            <>
              <Row label="Server ID" value={mgmt.serverId} />
              <Row label="Compose dir" value={mgmt.composeDir} />
              <Row label="Used storage" value={usedStorage} />
              <Row label="Compose file" value={mgmt.composeFile} />
              <Row label="Service" value={mgmt.composeService} />
            </>
          )}
          {item.actions?.length > 0 && <Row label="Actions" value={item.actions.join(', ')} />}
        </Section>
      )}

      {/* Items with a Power sheet show the plug there */}
      {item.powerSwitch && !sheets.includes('power') && (
        <Section id="item-details-power-summary" title="Power">
          <Row
            label="Power switch"
            value={`${item.powerSwitch.name || item.powerSwitch.device} (${item.powerSwitch.gatewayName}): ${item.powerSwitch.state?.toLowerCase() ?? 'unknown'}`}
          />
        </Section>
      )}

      {item.zigbee && (
        <Section id="item-details-switches" title="Switches">
          <ZigbeeSwitchList item={item} onSwitch={onSwitch} />
        </Section>
      )}
    </div>
  )

  return (
    <div id="item-details-modal" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 dark:bg-black/60 p-4">
      <div id="item-details-dialog" className={`bg-white dark:bg-gray-800 rounded-xl shadow-2xl w-full ${tabbed ? 'max-w-lg' : 'max-w-sm'} flex flex-col max-h-[85vh]`}>
        {/* Header */}
        <div id="item-details-header" className={`flex items-center justify-between px-4 py-3 shrink-0 ${tabbed ? '' : 'border-b border-gray-200 dark:border-gray-700'}`}>
          <div className="flex items-center gap-3 min-w-0">
            <h2 id="item-details-title" className="text-base font-semibold text-gray-900 dark:text-white truncate">{item.name}</h2>
            <StatusBadge status={item.status} />
          </div>
          <button
            id="item-details-close-btn"
            onClick={onClose}
            className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 text-lg leading-none ml-2 shrink-0"
          >
            ✕
          </button>
        </div>

        {/* Sheets (bottom line as inset shadow, like the edit dialog: a border would be cut off when scrolling) */}
        {tabbed && (
          <div
            id="item-details-tabs"
            role="tablist"
            className="scroll-tabs flex gap-1 px-4 shrink-0 shadow-[inset_0_-1px_0_theme(colors.gray.200)] dark:shadow-[inset_0_-1px_0_theme(colors.gray.700)]"
          >
            {SHEETS.filter(([value]) => sheets.includes(value)).map(([value, label]) => (
              <button
                key={value}
                id={`item-details-tab-${value}`}
                type="button"
                role="tab"
                aria-selected={sheet === value}
                onClick={() => setSheet(value)}
                className={`relative shrink-0 whitespace-nowrap px-3 py-2 text-sm border-b-2 transition-colors ${
                  sheet === value
                    ? 'border-blue-600 text-blue-600 dark:border-blue-400 dark:text-blue-400 font-medium'
                    : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {/* Body */}
        <div id="item-details-body" className={`px-4 overflow-y-auto flex-1 ${tabbed ? 'min-h-[16rem]' : ''}`}>
          {sheet === 'overview' && overview}
          {sheet === 'usage' && <ServerUsage item={item} details={server} />}
          {sheet === 'power' && <PowerSheet item={item} token={token} />}
        </div>

        {/* Footer */}
        <div id="item-details-footer" className="flex items-center justify-end gap-2 px-4 py-3 border-t border-gray-200 dark:border-gray-700 shrink-0">
          {item.actions?.map((action) => (
            <ActionButton key={action} item={item} action={action} onAction={onAction} />
          ))}
          {item.powerSwitch && (
            <PowerSwitchButton gatewayId={item.powerSwitch.gatewayId} sw={item.powerSwitch} onSwitch={onSwitch} />
          )}
          <button
            id="item-details-edit-btn"
            onClick={() => { onClose(); onEdit(item) }}
            className="text-sm border border-gray-300 dark:border-gray-600 dark:text-gray-300 rounded px-4 py-1.5 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
          >
            Edit
          </button>
          <button
            id="item-details-footer-close-btn"
            onClick={onClose}
            className="text-sm border border-gray-300 dark:border-gray-600 dark:text-gray-300 rounded px-4 py-1.5 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  )
}

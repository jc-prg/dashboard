import { useState, useEffect } from 'react'
import StatusBadge from './StatusBadge'
import ActionButton from './ActionButton'
import { WarningList } from './WarningBadge'
import { OS_LABELS } from '../data/osOptions'
import { CATEGORY_LABELS } from '../data/categories'
import PowerSwitchButton from './PowerSwitchButton'
import ZigbeeSwitchList from './ZigbeeSwitchList'
import PowerChart from './PowerChart'

function Row({ label, value }) {
  if (!value && value !== 0) return null
  return (
    <div className="flex items-start justify-between py-2 border-b border-gray-100 dark:border-gray-700 last:border-0 gap-4">
      <span className="text-xs text-gray-500 dark:text-gray-400 shrink-0">{label}</span>
      <span className="text-xs font-medium text-gray-900 dark:text-white text-right break-all">{value}</span>
    </div>
  )
}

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

export default function ItemDetailsModal({ item, token, onAction, onSwitch, onEdit, onClose }) {
  const mgmt = item.managementInfo
  const usedStorage = useComposeStorage(item, token)
  // only for plugs that measure power (history recorded or a value reported right now)
  const showPower = !!item.powerSwitch && (item.powerSwitch.hasPowerHistory || item.powerSwitch.power != null)

  return (
    <div id="item-details-modal" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 dark:bg-black/60 p-4">
      <div id="item-details-dialog" className={`bg-white dark:bg-gray-800 rounded-xl shadow-2xl w-full ${showPower ? 'max-w-lg' : 'max-w-sm'} flex flex-col max-h-[85vh]`}>
        {/* Header */}
        <div id="item-details-header" className="flex items-center justify-between px-4 py-3 border-b border-gray-200 dark:border-gray-700 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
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

        {/* Body */}
        <div id="item-details-body" className="px-4 py-2 overflow-y-auto flex-1">
          <WarningList warnings={item.warnings} className="py-2" />
          <Row label="Category" value={CATEGORY_LABELS[item.category] ?? item.category} />
          {item.description && <Row label="Description" value={item.description} />}
          {item.url && (
            <div className="flex items-center justify-between py-2 border-b border-gray-100 dark:border-gray-700 gap-4">
              <span className="text-xs text-gray-500 dark:text-gray-400 shrink-0">URL</span>
              <a
                id="item-details-url-link"
                href={item.url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs text-blue-600 dark:text-blue-400 hover:underline text-right break-all"
              >
                {item.url}
              </a>
            </div>
          )}
          {item.healthCheck && <Row label="Health check" value={item.healthCheck} />}
          {item.securitySources?.length > 0 && <Row label="Security sources" value={item.securitySources.join(', ')} />}
          {item.tags?.length > 0 && (
            <div className="flex items-center justify-between py-2 border-b border-gray-100 dark:border-gray-700 gap-4">
              <span className="text-xs text-gray-500 dark:text-gray-400 shrink-0">Tags</span>
              <div className="flex flex-wrap gap-1 justify-end">
                {item.tags.map((tag) => (
                  <span key={tag} className="text-xs bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-400 px-1.5 py-0.5 rounded">
                    {tag}
                  </span>
                ))}
              </div>
            </div>
          )}
          {item.actions?.length > 0 && (
            <Row label="Actions" value={item.actions.join(', ')} />
          )}
          {item.powerSwitch && (
            <Row
              label="Power switch"
              value={`${item.powerSwitch.name || item.powerSwitch.device} (${item.powerSwitch.gatewayName}): ${item.powerSwitch.state?.toLowerCase() ?? 'unknown'}`}
            />
          )}
          {showPower && <PowerChart itemId={item.id} token={token} />}
          {item.zigbee && (
            <div className="py-2 border-b border-gray-100 dark:border-gray-700">
              <span className="text-xs text-gray-500 dark:text-gray-400">Switches</span>
              <ZigbeeSwitchList item={item} onSwitch={onSwitch} />
            </div>
          )}
          {mgmt && (
            <>
              <Row label="Management" value={MGMT_TYPE_LABELS[mgmt.type] ?? mgmt.type} />
              {mgmt.type === 'ssh-server' && (
                <>
                  <Row label="Host" value={mgmt.host} />
                  <Row label="Port" value={mgmt.port !== 22 ? mgmt.port : null} />
                  <Row label="User" value={mgmt.user} />
                  <Row label="OS" value={OS_LABELS[mgmt.os] || mgmt.os} />
                  <Row label="Check interval" value={mgmt.checkInterval ? `${mgmt.checkInterval}s` : null} />
                  <Row label="CPU warning" value={mgmt.cpuWarning ? `≥ ${mgmt.cpuWarning}%` : null} />
                  <Row label="Memory warning" value={mgmt.memoryWarning ? `≥ ${mgmt.memoryWarning}%` : null} />
                  {mgmt.storageWarnings?.length > 0 && (
                    <Row
                      label="Storage warnings"
                      value={mgmt.storageWarnings.map(w => `${w.mount} ≥ ${w.percent}%`).join(', ')}
                    />
                  )}
                </>
              )}
              {mgmt.type === 'ssh-compose' && (
                <>
                  <Row label="Server ID" value={mgmt.serverId} />
                  <Row label="Compose dir" value={mgmt.composeDir} />
                  <Row label="Used storage" value={usedStorage} />
                  {mgmt.composeFile && <Row label="Compose file" value={mgmt.composeFile} />}
                  {mgmt.composeService && <Row label="Service" value={mgmt.composeService} />}
                </>
              )}
            </>
          )}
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

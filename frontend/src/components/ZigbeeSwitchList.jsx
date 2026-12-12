import PowerSwitchButton from './PowerSwitchButton'

const DOT = {
  ON: 'bg-green-500',
  OFF: 'bg-gray-400 dark:bg-gray-500',
}

// Plugs of a zigbee-gateway item (item.zigbee: the items they power) with state, power and toggle.
// readOnly (edit form): without the toggle.
export default function ZigbeeSwitchList({ item, onSwitch, readOnly = false }) {
  const zb = item.zigbee
  if (!zb) return null
  if (!zb.connected) {
    return <p className="text-xs text-red-600 dark:text-red-400">Gateway not connected</p>
  }
  if (zb.switches.length === 0) {
    return <p className="text-xs text-gray-400 dark:text-gray-500">No devices connected</p>
  }
  return (
    <ul className="flex flex-col divide-y divide-gray-100 dark:divide-gray-700">
      {zb.switches.map(sw => (
        <li key={sw.device} className="flex items-center gap-2 py-1.5">
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${sw.available ? (DOT[sw.state] ?? 'bg-amber-400') : 'bg-red-500'}`}
            title={sw.available ? (sw.state ?? 'unknown') : 'unavailable'}
          />
          <span className="flex flex-col min-w-0 flex-1">
            <span className="text-xs font-medium text-gray-900 dark:text-white truncate">{sw.name || sw.device}</span>
            <span className="text-[11px] text-gray-500 dark:text-gray-400 truncate">
              {sw.device}{readOnly ? ` · ${sw.available ? (sw.state === 'ON' ? 'on' : sw.state === 'OFF' ? 'off' : 'unknown') : 'unavailable'}` : ''}
            </span>
          </span>
          {sw.power != null && sw.state === 'ON' && (
            <span className="text-[11px] tabular-nums text-gray-500 dark:text-gray-400 shrink-0">{sw.power} W</span>
          )}
          {!readOnly && <PowerSwitchButton gatewayId={item.id} sw={sw} onSwitch={onSwitch} />}
        </li>
      ))}
    </ul>
  )
}

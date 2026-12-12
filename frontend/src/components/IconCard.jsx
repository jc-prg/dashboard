import StatusBadge from './StatusBadge'
import ActionButton from './ActionButton'
import WarningBadge from './WarningBadge'
import PowerSwitchButton from './PowerSwitchButton'
import { iconOpensDetails } from './ItemDetailsModal'

// Tile background: subtle category tint — near white in light mode, near black in dark mode
// (950 at half opacity blends with the gray-900 page background)
const TILE_BG = {
  project: 'bg-blue-50 dark:bg-blue-950/50',
  server: 'bg-purple-50 dark:bg-purple-950/50',
  tool: 'bg-emerald-50 dark:bg-emerald-950/50',
  'zigbee-gateway': 'bg-emerald-50 dark:bg-emerald-950/50',
  workplace: 'bg-amber-50 dark:bg-amber-950/50',
}

// Fallback when an item has neither emoji nor favicon: first letter in the category color.
// The tile itself already carries the category background, so the letter box is lightened.
const FALLBACK_BG = {
  project: 'bg-white/70 text-blue-700 dark:bg-gray-900/40 dark:text-blue-300',
  server: 'bg-white/70 text-purple-700 dark:bg-gray-900/40 dark:text-purple-300',
  tool: 'bg-white/70 text-emerald-700 dark:bg-gray-900/40 dark:text-emerald-300',
  'zigbee-gateway': 'bg-white/70 text-emerald-700 dark:bg-gray-900/40 dark:text-emerald-300',
  workplace: 'bg-white/70 text-amber-700 dark:bg-gray-900/40 dark:text-amber-300',
}

const STATUS_LABEL = {
  online: 'Online',
  offline: 'Offline',
  unknown: 'Unknown',
  'srv-off': 'Server offline',
}

function BigIcon({ item, icon }) {
  if (item.iconEmoji) {
    return <span className="text-5xl leading-none select-none" aria-hidden="true">{item.iconEmoji}</span>
  }
  if (icon) {
    return (
      <img
        src={icon}
        alt=""
        className={`w-14 h-14 object-contain rounded-lg ${item.iconInvertDark ? 'dark:invert' : ''}`}
      />
    )
  }
  const letter = item.name.replace(/[^a-zA-Z0-9]/g, '').charAt(0).toUpperCase() || '?'
  return (
    <span className={`w-14 h-14 rounded-xl flex items-center justify-center text-2xl font-semibold ${FALLBACK_BG[item.category] ?? 'bg-gray-100 text-gray-600'}`}>
      {letter}
    </span>
  )
}

// Same amber as the warning icon
const WARNING_BORDER = 'border-2 border-amber-500 dark:border-amber-400'

const BUTTON_CLASS = 'border border-gray-300 dark:border-gray-600 rounded p-1 text-gray-500 dark:text-gray-400 hover:border-gray-500 hover:text-gray-900 dark:hover:text-white transition-colors flex items-center justify-center'

const ICON_LINK_CLASS = 'h-16 mb-2 flex items-center justify-center'

export default function IconCard({ item, icon, onAction, onSwitch, onEdit, onItemDetails }) {
  const iconBlock = <BigIcon item={item} icon={icon} />

  return (
    <div className={`relative ${TILE_BG[item.category] ?? 'bg-gray-50 dark:bg-gray-950/50'} ${item.warnings?.length ? WARNING_BORDER : 'border border-gray-200 dark:border-gray-700'} rounded-lg px-2 pb-3 pt-4 flex flex-col items-center gap-2 hover:shadow-sm transition-shadow`}>
      {/* Active warnings (e.g. low storage) in the opposite corner */}
      {item.warnings?.length > 0 && (
        <span className="absolute top-2 left-2"><WarningBadge warnings={item.warnings} /></span>
      )}

      {/* Online status in the corner */}
      <span className="absolute top-2 right-2" title={STATUS_LABEL[item.status] ?? item.status}>
        <StatusBadge status={item.status} compact />
      </span>

      {/* Large icon — servers and workplaces: the same details dialog as (i); otherwise the app */}
      {iconOpensDetails(item) ? (
        <button onClick={() => onItemDetails(item)} title="Details" className={ICON_LINK_CLASS}>
          {iconBlock}
        </button>
      ) : item.url ? (
        <a href={item.url} target="_blank" rel="noopener noreferrer" title={`Open ${item.name}`} className={ICON_LINK_CLASS}>
          {iconBlock}
        </a>
      ) : (
        <span className={ICON_LINK_CLASS}>{iconBlock}</span>
      )}

      <span className="w-full text-center text-xs font-medium text-gray-900 dark:text-white truncate" title={item.name}>
        {item.name}
      </span>

      {/* Details, SSH actions, power, edit – the grid's min tile width (Dashboard) fits five in one row */}
      <div className="flex flex-wrap items-center justify-center gap-1">
        <button onClick={() => onItemDetails(item)} title="Details" className={BUTTON_CLASS}>
          <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="16" x2="12" y2="12" />
            <line x1="12" y1="8" x2="12.01" y2="8" />
          </svg>
        </button>
        {item.actions?.map((action) => (
          <ActionButton key={action} item={item} action={action} onAction={onAction} />
        ))}
        {item.powerSwitch && (
          <PowerSwitchButton gatewayId={item.powerSwitch.gatewayId} sw={item.powerSwitch} onSwitch={onSwitch} />
        )}
        <button onClick={() => onEdit(item)} title="Edit item" className={BUTTON_CLASS}>
          <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 20h9" />
            <path d="M16.5 3.5a2.121 2.121 0 013 3L7 19l-4 1 1-4L16.5 3.5z" />
          </svg>
        </button>
      </div>
    </div>
  )
}

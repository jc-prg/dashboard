import StatusBadge from './StatusBadge'
import ActionButton from './ActionButton'
import DeleteButton from './DeleteButton'
import WarningBadge, { WarningList } from './WarningBadge'
import PowerSwitchButton from './PowerSwitchButton'
import ZigbeeSwitchList from './ZigbeeSwitchList'
import { iconOpensDetails } from './ItemDetailsModal'

const HEADER_BG = {
  project: 'bg-blue-100 dark:bg-blue-950',
  server: 'bg-purple-100 dark:bg-purple-950',
  tool: 'bg-emerald-100 dark:bg-emerald-950',
  'zigbee-gateway': 'bg-emerald-100 dark:bg-emerald-950',
  workplace: 'bg-amber-100 dark:bg-amber-950',
}

export default function ItemCard({ item, icon, onAction, onSwitch, onEdit, onDelete, onItemDetails }) {
  const headerBg = HEADER_BG[item.category] ?? 'bg-gray-100'

  return (
    <div className={`bg-white dark:bg-gray-800 ${item.warnings?.length ? 'border-2 border-amber-500 dark:border-amber-400' : 'border border-gray-200 dark:border-gray-700'} rounded-lg overflow-hidden flex flex-col hover:shadow-sm transition-shadow`}>
      {/* Colored header */}
      <div className={`${headerBg} px-4 py-3 flex items-center justify-between gap-2`}>
        <span className="flex items-center gap-2 min-w-0">
          {item.iconEmoji
            ? <span className="w-5 h-5 shrink-0 text-base leading-5 text-center" aria-hidden="true">{item.iconEmoji}</span>
            : icon && <img src={icon} alt="" className={`w-5 h-5 shrink-0 rounded-sm object-contain ${item.iconInvertDark ? 'dark:invert' : ''}`} />}
          <span className="font-medium text-gray-900 dark:text-white text-sm truncate">{item.name}</span>
        </span>
        <span className="flex items-center gap-1.5 shrink-0">
          <WarningBadge warnings={item.warnings} />
          <span className="sm:hidden"><StatusBadge status={item.status} compact /></span>
          <span className="hidden sm:inline-flex"><StatusBadge status={item.status} /></span>
        </span>
      </div>

      {/* Mobile-only compact footer */}
      <div className="sm:hidden px-3 py-2 flex gap-2">
        <button
          onClick={() => onItemDetails(item)}
          className="flex-1 text-xs border border-gray-300 dark:border-gray-600 rounded px-2 py-1 text-gray-600 dark:text-gray-300 hover:border-gray-500 hover:text-gray-900 dark:hover:text-white transition-colors"
        >
          Details
        </button>
        {item.url && (
          <a
            href={item.url}
            target="_blank"
            rel="noopener noreferrer"
            className="flex-1 text-center text-xs border border-gray-300 dark:border-gray-600 rounded px-2 py-1 text-gray-600 dark:text-gray-300 hover:border-gray-500 hover:text-gray-900 dark:hover:text-white transition-colors"
          >
            Open
          </a>
        )}
      </div>

      {/* Desktop body */}
      <div className="hidden sm:flex px-4 py-3 flex-col gap-3 flex-1">
        <WarningList warnings={item.warnings} />

        {/* Description */}
        {item.description && (
          <p className="text-xs text-gray-500 dark:text-gray-400 leading-relaxed">{item.description}</p>
        )}

        <ZigbeeSwitchList item={item} onSwitch={onSwitch} />

        {/* Tags */}
        {item.tags?.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {item.tags.map((tag) => (
              <span key={tag} className="text-xs bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-400 px-1.5 py-0.5 rounded">
                {tag}
              </span>
            ))}
          </div>
        )}

        {/* Footer: link + SSH actions + edit/delete */}
        <div className="flex items-center gap-2 mt-auto pt-1 flex-wrap">
          {item.url && (
            <a
              href={item.url}
              target="_blank"
              rel="noopener noreferrer"
              title="Open"
              className="border border-gray-300 dark:border-gray-600 rounded p-1 text-gray-500 dark:text-gray-400 hover:border-gray-500 hover:text-gray-900 dark:hover:text-white transition-colors flex items-center justify-center"
            >
              <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6" />
                <polyline points="15 3 21 3 21 9" />
                <line x1="10" y1="14" x2="21" y2="3" />
              </svg>
            </a>
          )}

          {iconOpensDetails(item) && (
            <button
              onClick={() => onItemDetails(item)}
              className="text-xs border border-gray-300 dark:border-gray-600 rounded px-2 py-0.5 text-gray-600 dark:text-gray-300 hover:border-gray-500 hover:text-gray-900 dark:hover:text-white transition-colors"
            >
              Details
            </button>
          )}

          {item.actions?.map((action) => (
            <ActionButton key={action} item={item} action={action} onAction={onAction} />
          ))}

          {item.powerSwitch && (
            <PowerSwitchButton gatewayId={item.powerSwitch.gatewayId} sw={item.powerSwitch} onSwitch={onSwitch} />
          )}

          {/* Spacer pushes edit/delete to the right */}
          <span className="flex-1" />

          <button
            onClick={() => onEdit(item)}
            title="Edit item"
            className="text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors text-sm leading-none"
          >
            ✎
          </button>
          <DeleteButton item={item} onDelete={onDelete} />
        </div>
      </div>
    </div>
  )
}

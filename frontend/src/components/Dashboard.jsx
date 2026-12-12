import { useState, useRef, useEffect } from 'react'
import { useItems } from '../hooks/useItems'
import { useConnectionStatus } from '../hooks/useConnectionStatus'
import { useSettings } from '../hooks/useSettings'
import ItemCard from './ItemCard'
import IconCard from './IconCard'
import CategoryFilter from './CategoryFilter'
import FilterMenu from './FilterMenu'
import HeaderMenu from './HeaderMenu'
import ItemFormModal from './ItemFormModal'
import AuditLogModal from './AuditLogModal'
import SecurityView, { parseSecurityHash } from './SecurityView'
import SecurityBadge from './SecurityBadge'
import ComposeView from './ComposeView'
import ServerDetailsModal from './ServerDetailsModal'
import ItemDetailsModal from './ItemDetailsModal'
import { FILTER_CATEGORIES, filterCategoryOf } from '../data/categories'
import { useStoredState } from '../hooks/useStoredState'

const CATEGORIES = ['all', ...FILTER_CATEGORIES]

// Filters are kept in localStorage, so they survive a reload (per browser)
const sanitizeCategory = c => (CATEGORIES.includes(c) ? c : undefined)
const sanitizeFilters = f => (f && typeof f === 'object' ? {
  onlineOnly: f.onlineOnly === true,
  tags: Array.isArray(f.tags) ? f.tags.filter(t => typeof t === 'string') : [],
} : undefined)

export default function Dashboard({ token, onLogout, onTwoFactorRequired, isDark, toggleDark }) {
  const [category, setCategory] = useStoredState('dashboard.category', 'all', sanitizeCategory)
  const [storedFilters, setFilters] = useStoredState('dashboard.filters', { onlineOnly: false, tags: [] }, sanitizeFilters)
  const [modal, setModal] = useState(null) // null | { item: null } | { item: <item> }
  const [detailsItem, setDetailsItem] = useState(null)
  const [itemDetailsItem, setItemDetailsItem] = useState(null)
  const [showLog, setShowLog] = useState(false)
  // a deep link (#security/alert/<id>, e.g. from a mail) survives login and 2FA: the hash stays in the url
  const [showSecurity, setShowSecurity] = useState(() => parseSecurityHash(window.location.hash) !== null)
  // links like #security/alert/<id> (e.g. the security warning of an item) open the Security view
  useEffect(() => {
    const onHash = () => { if (parseSecurityHash(window.location.hash)) setShowSecurity(true) }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])
  const [showCompose, setShowCompose] = useState(false)
  const [importError, setImportError] = useState(null)
  const importInputRef = useRef(null)
  const { settings, loaded: settingsLoaded, updateSettings } = useSettings(token)
  const iconMode = settings.iconMode

  function toggleIconMode() {
    updateSettings({ iconMode: !iconMode })
  }

  function setFilter(key, value) { setFilters(f => ({ ...f, [key]: value })) }

  const isOnline = useConnectionStatus(token)

  const {
    items, icons, loading, error, refresh,
    triggerAction, setSwitch, createItem, updateItem, deleteItem, reloadIcon, exportConfig, importConfig,
  } = useItems(token, onLogout, isOnline, onTwoFactorRequired)

  const availableTags = [...new Set(items.flatMap(i => i.tags ?? []))].sort()
  // a stored tag that no item has any more would hide everything (and has no checkbox to clear it)
  const filters = items.length === 0 ? storedFilters
    : { ...storedFilters, tags: storedFilters.tags.filter(t => availableTags.includes(t)) }

  const filtered = (category === 'all' ? items : items.filter((i) => filterCategoryOf(i.category) === category))
    .filter((i) => !filters.onlineOnly || i.status === 'online')
    .filter((i) => filters.tags.length === 0 || filters.tags.every(t => i.tags?.includes(t)))
    .slice().sort((a, b) => a.name.localeCompare(b.name))

  function openAdd() { setModal({ item: null }) }
  function openEdit(item) { setModal({ item }) }
  function closeModal() { setModal(null) }

  async function handleImportFile(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (!window.confirm(`Import "${file.name}"? This will overwrite the current configuration.`)) return
    try {
      const text = await file.text()
      const json = JSON.parse(text)
      setImportError(null)
      await importConfig(json)
    } catch (err) {
      setImportError(err.message)
    }
  }

  async function handleSave(body) {
    if (modal.item) {
      await updateItem(modal.item.id, body)
    } else {
      await createItem(body)
    }
  }

  return (
    <div id="dashboard" className="min-h-screen bg-gray-50 dark:bg-gray-900">
      {!isOnline && (
        <div id="dashboard-offline-banner" className="safe-top fixed inset-x-0 top-0 z-50 flex items-center justify-center gap-2 bg-red-600 px-4 py-2 text-sm font-medium text-white shadow-md">
          <span className="inline-block h-2 w-2 rounded-full bg-white opacity-80 animate-pulse" />
          Backend unreachable — retrying…
        </div>
      )}
      {importError && (
        <div id="dashboard-import-error-banner" className="safe-top fixed inset-x-0 top-0 z-50 flex items-center justify-center gap-3 bg-red-600 px-4 py-2 text-sm font-medium text-white shadow-md">
          Import failed: {importError}
          <button id="dashboard-import-error-dismiss-btn" onClick={() => setImportError(null)} className="underline">Dismiss</button>
        </div>
      )}
      <header id="dashboard-header" className="sticky top-0 z-10 bg-white dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 px-6 py-4 flex items-center justify-between">
        <h1 id="dashboard-title" className="text-xl font-semibold text-gray-900 dark:text-white">jc://dashboard/</h1>
        <div className="flex items-center gap-2">
          <button
            id="dashboard-theme-btn"
            onClick={toggleDark}
            title="Toggle theme"
            className="text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-white px-1.5 py-1 rounded hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors text-base"
          >
            {isDark ? '☀' : '☾'}
          </button>
          <button
            id="dashboard-refresh-btn"
            onClick={refresh}
            title="Refresh"
            className="text-lg text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-white px-1.5 py-0.5 rounded hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
          >
            ↻
          </button>
          <SecurityBadge token={token} onClick={() => setShowSecurity(true)} />
          <HeaderMenu
            onAddItem={openAdd}
            onRefreshStatus={refresh}
            onShowCompose={() => setShowCompose(true)}
            onShowLog={() => setShowLog(true)}
            onShowSecurity={() => setShowSecurity(true)}
            onExport={exportConfig}
            onImport={() => importInputRef.current?.click()}
            onLogout={onLogout}
            iconMode={iconMode}
            onToggleIconMode={toggleIconMode}
          />
          <input
            id="dashboard-import-input"
            ref={importInputRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={handleImportFile}
          />
        </div>
      </header>

      <main id="dashboard-main" className="px-6 py-6 max-w-7xl mx-auto">
        <div id="dashboard-filter-bar" className="flex items-center gap-3 flex-wrap">
          <CategoryFilter categories={CATEGORIES} active={category} onChange={setCategory} />
          <FilterMenu filters={filters} onChange={setFilter} availableTags={availableTags} />
        </div>

        {loading && (
          <p id="dashboard-loading" className="text-gray-400 dark:text-gray-500 mt-10 text-center text-sm">Loading…</p>
        )}
        {error && (
          <p id="dashboard-error" className="text-red-500 mt-10 text-center text-sm">Error: {error}</p>
        )}

        {!loading && settingsLoaded && iconMode && (
          <div id="dashboard-icon-grid" className="mt-6 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7 gap-3">
            {filtered.map((item) => (
              <IconCard key={item.id} item={item} icon={icons[item.id]} onAction={triggerAction} onSwitch={setSwitch} onEdit={openEdit} onDetails={setDetailsItem} onItemDetails={setItemDetailsItem} />
            ))}
          </div>
        )}

        {!loading && settingsLoaded && !iconMode && (
          <div id="dashboard-item-grid" className="mt-6 grid grid-cols-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {filtered.map((item) => (
              <ItemCard
                key={item.id}
                item={item}
                icon={icons[item.id]}
                onAction={triggerAction}
                onSwitch={setSwitch}
                onEdit={openEdit}
                onDelete={deleteItem}
                onDetails={setDetailsItem}
                onItemDetails={setItemDetailsItem}
              />
            ))}
          </div>
        )}

        {!loading && filtered.length === 0 && !error && (
          <div id="dashboard-empty" className="mt-10 text-center">
            <p className="text-gray-400 dark:text-gray-500 text-sm">No items in this category.</p>
            {category === 'all' && (
              <button
                id="dashboard-add-first-item-btn"
                onClick={openAdd}
                className="mt-3 text-sm text-blue-600 hover:text-blue-800"
              >
                Add your first item →
              </button>
            )}
          </div>
        )}
      </main>

      <div
        id="dashboard-version"
        className="fixed z-0 pointer-events-none select-none text-[11px] text-gray-400 dark:text-gray-500"
        style={{ right: 'max(env(safe-area-inset-right), 0.75rem)', bottom: 'max(env(safe-area-inset-bottom), 0.5rem)' }}
      >
        v{__APP_VERSION__}
      </div>

      {modal !== null && (
        <ItemFormModal
          item={modal.item}
          token={token}
          icon={modal.item ? icons[modal.item.id] : null}
          onReloadIcon={reloadIcon}
          servers={items.filter(i => i.category === 'server')}
          gateways={items.filter(i => i.category === 'zigbee-gateway')}
          onSave={handleSave}
          onSaveCopy={createItem}
          onDelete={deleteItem}
          onClose={closeModal}
        />
      )}

      {detailsItem && (
        <ServerDetailsModal item={detailsItem} token={token} onClose={() => setDetailsItem(null)} />
      )}

      {itemDetailsItem && (
        <ItemDetailsModal item={items.find(i => i.id === itemDetailsItem.id) ?? itemDetailsItem} token={token} onAction={triggerAction} onSwitch={setSwitch} onEdit={openEdit} onClose={() => setItemDetailsItem(null)} />
      )}

      {showCompose && (
        <ComposeView items={items} onAction={triggerAction} onClose={() => setShowCompose(false)} />
      )}

      {showLog && (
        <AuditLogModal token={token} onClose={() => setShowLog(false)} />
      )}

      {showSecurity && (
        <SecurityView token={token} onClose={() => setShowSecurity(false)} />
      )}
    </div>
  )
}

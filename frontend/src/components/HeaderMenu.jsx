import { useState, useRef, useEffect } from 'react'

function MenuIcon() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="3" y1="6" x2="21" y2="6" />
      <line x1="3" y1="12" x2="21" y2="12" />
      <line x1="3" y1="18" x2="21" y2="18" />
    </svg>
  )
}

export default function HeaderMenu({ onAddItem, onRefreshStatus, onShowCompose, onShowLog, onShowSecurity, onExport, onImport, onLogout, iconMode, onToggleIconMode }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)

  useEffect(() => {
    if (!open) return
    function handleClick(e) {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false)
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [open])

  function action(fn) {
    setOpen(false)
    fn()
  }

  return (
    <div id="header-menu" className="relative" ref={ref}>
      <button
        id="header-menu-toggle-btn"
        onClick={() => setOpen(o => !o)}
        title="Menu"
        className={`flex items-center px-1.5 py-1 rounded transition-colors ${
          open
            ? 'bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-white'
            : 'text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-700'
        }`}
      >
        <MenuIcon />
      </button>

      {open && (
        <div id="header-menu-panel" className="absolute right-0 mt-1.5 w-44 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-lg z-50 py-1">
          <button
            id="header-menu-add-item-btn"
            onClick={() => action(onAddItem)}
            className="w-full text-left px-4 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
          >
            + Add item
          </button>
          <button
            id="header-menu-refresh-status-btn"
            onClick={() => action(onRefreshStatus)}
            className="w-full text-left px-4 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
          >
            Refresh status
          </button>
          <button
            id="header-menu-control-center-btn"
            onClick={() => action(onShowCompose)}
            className="w-full text-left px-4 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
          >
            Control center
          </button>
          <button
            id="header-menu-action-log-btn"
            onClick={() => action(onShowLog)}
            className="w-full text-left px-4 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
          >
            Action log
          </button>
          <button
            id="header-menu-security-btn"
            onClick={() => action(onShowSecurity)}
            className="w-full text-left px-4 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
          >
            Security
          </button>
          <button
            id="header-menu-icon-mode-btn"
            onClick={() => action(onToggleIconMode)}
            className="w-full text-left px-4 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors flex items-center justify-between"
          >
            Icon mode
            {iconMode && <span className="text-blue-600 dark:text-blue-400">✓</span>}
          </button>
          <div className="my-1 border-t border-gray-100 dark:border-gray-700" />
          <button
            id="header-menu-export-btn"
            onClick={() => action(onExport)}
            className="w-full text-left px-4 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
          >
            Export config
          </button>
          <button
            id="header-menu-import-btn"
            onClick={() => action(onImport)}
            className="w-full text-left px-4 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
          >
            Import config
          </button>
          <div className="my-1 border-t border-gray-100 dark:border-gray-700" />
          <button
            id="header-menu-logout-btn"
            onClick={() => action(onLogout)}
            className="w-full text-left px-4 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
          >
            Sign out
          </button>
        </div>
      )}
    </div>
  )
}

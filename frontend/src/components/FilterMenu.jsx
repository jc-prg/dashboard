import { useState, useRef, useEffect } from 'react'

function FilterIcon() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
    </svg>
  )
}

export default function FilterMenu({ filters, onChange, availableTags = [] }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)

  const activeCount = (filters.onlineOnly ? 1 : 0) + (filters.tags?.length ?? 0)

  function toggleTag(tag) {
    const current = filters.tags ?? []
    const next = current.includes(tag) ? current.filter(t => t !== tag) : [...current, tag]
    onChange('tags', next)
  }

  useEffect(() => {
    if (!open) return
    function handleClick(e) {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false)
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [open])

  return (
    <div id="filter-menu" className="relative ml-auto" ref={ref}>
      <button
        id="filter-menu-toggle-btn"
        onClick={() => setOpen(o => !o)}
        title="Filters"
        className={`relative flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-md font-medium transition-colors ${
          activeCount > 0
            ? 'bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white'
            : 'text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700'
        }`}
      >
        <FilterIcon />
        {activeCount > 0 && (
          <span className="text-xs font-bold">{activeCount}</span>
        )}
      </button>

      {open && (
        <div id="filter-menu-panel" className="absolute right-0 mt-1.5 w-48 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-lg z-50 py-1">
          <label className="flex items-center gap-2.5 px-3 py-2 hover:bg-gray-50 dark:hover:bg-gray-700 cursor-pointer text-sm text-gray-700 dark:text-gray-300">
            <input
              id="filter-menu-online-only-checkbox"
              type="checkbox"
              checked={filters.onlineOnly}
              onChange={e => onChange('onlineOnly', e.target.checked)}
              className="accent-green-600"
            />
            Online only
          </label>
          {availableTags.length > 0 && (
            <>
              <div className="border-t border-gray-100 dark:border-gray-700 mx-3 my-1" />
              <p className="px-3 py-1 text-xs text-gray-400 dark:text-gray-500 font-medium uppercase tracking-wide">Tags</p>
              {availableTags.map(tag => (
                <label key={tag} className="flex items-center gap-2.5 px-3 py-2 hover:bg-gray-50 dark:hover:bg-gray-700 cursor-pointer text-sm text-gray-700 dark:text-gray-300">
                  <input
                    type="checkbox"
                    checked={filters.tags?.includes(tag) ?? false}
                    onChange={() => toggleTag(tag)}
                    className="accent-blue-600"
                  />
                  {tag}
                </label>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  )
}

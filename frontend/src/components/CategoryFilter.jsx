import { useState, useRef, useEffect } from 'react'
import { CATEGORY_LABELS } from '../data/categories'

const STYLES = {
  all:     { active: 'bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white',   inactive: 'text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700' },
  project: { active: 'bg-blue-600 text-white',   inactive: 'text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950' },
  server:  { active: 'bg-emerald-600 text-white', inactive: 'text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950' },
  tool:    { active: 'bg-purple-600 text-white', inactive: 'text-purple-600 dark:text-purple-400 hover:bg-purple-50 dark:hover:bg-purple-950' },
  workplace: { active: 'bg-amber-500 text-white',  inactive: 'text-amber-600 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950' },
}

const BUTTON = 'capitalize text-sm px-3 py-1.5 rounded-md font-medium transition-colors'
const label = cat => CATEGORY_LABELS[cat] ?? cat

// Phones: only the selected category, a tap opens a menu with the others
function CategoryMenu({ categories, active, onChange }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  const s = STYLES[active] ?? STYLES.all

  useEffect(() => {
    if (!open) return
    function handleClick(e) {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false)
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [open])

  return (
    <div id="category-filter-menu" className="relative sm:hidden" ref={ref}>
      <button
        id="category-filter-menu-toggle-btn"
        onClick={() => setOpen(o => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        className={`${BUTTON} flex items-center gap-1.5 ${s.active}`}
      >
        {label(active)}
        <span className="text-[10px] opacity-80" aria-hidden="true">▾</span>
      </button>
      {open && (
        <div id="category-filter-menu-panel" role="menu" className="absolute left-0 mt-1.5 min-w-[10rem] bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-lg z-50 py-1 flex flex-col">
          {categories.filter(cat => cat !== active).map(cat => (
            <button
              key={cat}
              id={`category-filter-menu-${cat}-btn`}
              role="menuitem"
              onClick={() => { onChange(cat); setOpen(false) }}
              className={`text-left px-3 py-2 text-sm font-medium transition-colors ${(STYLES[cat] ?? STYLES.all).inactive}`}
            >
              {label(cat)}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export default function CategoryFilter({ categories, active, onChange }) {
  return (
    <>
      <CategoryMenu categories={categories} active={active} onChange={onChange} />
      <div id="category-filter" className="hidden sm:flex gap-1.5 flex-wrap">
        {categories.map((cat) => {
          const s = STYLES[cat] ?? STYLES.all
          return (
            <button
              key={cat}
              id={`category-filter-${cat}-btn`}
              onClick={() => onChange(cat)}
              className={`${BUTTON} ${active === cat ? s.active : s.inactive}`}
            >
              {label(cat)}
            </button>
          )
        })}
      </div>
    </>
  )
}

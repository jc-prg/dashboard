import { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'

const MENU_WIDTH = 320
const MENU_MARGIN = 8

// Floating, context-menu-like emoji picker anchored to anchorRef. Rendered into a portal
// with fixed positioning so the scrolling dialog body does not clip it. Opens below the
// anchor, or above it when there is not enough room below. Closes on outside click or Escape.
export function EmojiMenu({ anchorRef, value, onChange, onClose }) {
  const menuRef = useRef(null)
  const [pos, setPos] = useState(null)

  useLayoutEffect(() => {
    function place() {
      const anchor = anchorRef.current
      const menu = menuRef.current
      if (!anchor || !menu) return
      const a = anchor.getBoundingClientRect()
      const h = menu.offsetHeight
      const vw = window.innerWidth
      const vh = window.innerHeight
      const width = Math.min(MENU_WIDTH, vw - 2 * MENU_MARGIN)
      const left = Math.max(MENU_MARGIN, Math.min(a.left, vw - width - MENU_MARGIN))
      const fitsBelow = a.bottom + 4 + h <= vh - MENU_MARGIN
      const top = fitsBelow || a.top - 4 - h < MENU_MARGIN
        ? Math.min(a.bottom + 4, Math.max(MENU_MARGIN, vh - h - MENU_MARGIN))
        : a.top - 4 - h
      setPos({ top, left, width })
    }
    place()
    // Menu height changes once the emoji data has loaded
    const ro = new ResizeObserver(place)
    if (menuRef.current) ro.observe(menuRef.current)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [anchorRef])

  useEffect(() => {
    function handleMouseDown(e) {
      if (menuRef.current?.contains(e.target) || anchorRef.current?.contains(e.target)) return
      onClose()
    }
    function handleKey(e) {
      if (e.key === 'Escape') { e.stopPropagation(); onClose() }
    }
    document.addEventListener('mousedown', handleMouseDown)
    document.addEventListener('keydown', handleKey, true)
    return () => {
      document.removeEventListener('mousedown', handleMouseDown)
      document.removeEventListener('keydown', handleKey, true)
    }
  }, [anchorRef, onClose])

  return createPortal(
    <div
      id="emoji-picker-menu"
      ref={menuRef}
      role="menu"
      className="fixed z-[60] bg-white dark:bg-gray-800 rounded-lg shadow-xl"
      style={pos ? { top: pos.top, left: pos.left, width: pos.width } : { top: 0, left: 0, width: MENU_WIDTH, visibility: 'hidden' }}
    >
      <EmojiPicker value={value} onChange={onChange} autoFocus />
    </div>,
    document.body,
  )
}


// Emoji grid with search and group tabs. Data is loaded lazily to keep the main bundle small.
export default function EmojiPicker({ value, onChange, autoFocus = false }) {
  const [groups, setGroups] = useState(null)
  const [query, setQuery] = useState('')
  const [activeGroup, setActiveGroup] = useState(0)

  useEffect(() => {
    let cancelled = false
    import('../data/emojis').then(m => { if (!cancelled) setGroups(m.EMOJI_GROUPS) })
    return () => { cancelled = true }
  }, [])

  const visible = useMemo(() => {
    if (!groups) return []
    const q = query.trim().toLowerCase()
    if (!q) return groups[activeGroup]?.emojis ?? []
    return groups.flatMap(g => g.emojis).filter(([, name]) => name.includes(q))
  }, [groups, query, activeGroup])

  if (!groups) {
    return <p className="text-xs text-gray-400 dark:text-gray-500 py-2">Loading emojis…</p>
  }

  return (
    <div id="emoji-picker" className="border border-gray-200 dark:border-gray-700 rounded-lg overflow-hidden">
      <div className="p-2 border-b border-gray-200 dark:border-gray-700 flex flex-col gap-2">
        <input
          id="emoji-picker-search-input"
          className="w-full border border-gray-300 dark:border-gray-600 rounded px-2.5 py-1.5 text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
          value={query}
          onChange={e => setQuery(e.target.value)}
          autoFocus={autoFocus}
          placeholder="Search emojis (English), e.g. rocket"
        />
        {!query.trim() && (
          <div id="emoji-picker-groups" className="flex gap-1 overflow-x-auto">
            {groups.map((g, i) => (
              <button
                key={g.name}
                type="button"
                title={g.name}
                onClick={() => setActiveGroup(i)}
                className={`text-lg leading-none px-1.5 py-1 rounded shrink-0 transition-colors ${
                  i === activeGroup ? 'bg-blue-100 dark:bg-blue-900' : 'hover:bg-gray-100 dark:hover:bg-gray-700'
                }`}
              >
                {g.emojis[0]?.[0]}
              </button>
            ))}
          </div>
        )}
      </div>
      <div id="emoji-picker-grid" className="h-48 overflow-y-auto p-2 grid grid-cols-8 gap-0.5 content-start">
        {visible.map(([emoji, name]) => (
          <button
            key={emoji}
            type="button"
            title={name}
            onClick={() => onChange(emoji)}
            className={`text-xl leading-none aspect-square flex items-center justify-center rounded transition-colors ${
              emoji === value ? 'bg-blue-100 dark:bg-blue-900 ring-2 ring-blue-500' : 'hover:bg-gray-100 dark:hover:bg-gray-700'
            }`}
          >
            {emoji}
          </button>
        ))}
        {visible.length === 0 && (
          <p className="col-span-full text-xs text-gray-400 dark:text-gray-500 text-center py-4">No emojis found.</p>
        )}
      </div>
    </div>
  )
}

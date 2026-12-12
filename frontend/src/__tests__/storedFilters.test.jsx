import { render, screen, renderHook, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import Dashboard from '../components/Dashboard'
import { useStoredState } from '../hooks/useStoredState'

const items = [
  { id: 'nas', name: 'NAS', category: 'server', status: 'online', tags: ['home'], url: 'http://nas', actions: [] },
  { id: 'web', name: 'Web', category: 'server', status: 'offline', tags: [], url: 'http://web', actions: [] },
  { id: 'app', name: 'App', category: 'project', status: 'online', tags: ['home'], url: 'http://app', actions: [] },
]

vi.mock('../hooks/useItems', () => ({
  useItems: () => ({
    items, icons: {}, loading: false, error: null, refresh: vi.fn(), triggerAction: vi.fn(), setSwitch: vi.fn(),
    createItem: vi.fn(), updateItem: vi.fn(), deleteItem: vi.fn(), reloadIcon: vi.fn(), exportConfig: vi.fn(), importConfig: vi.fn(),
  }),
}))
vi.mock('../hooks/useSettings', () => ({
  useSettings: () => ({ settings: { iconMode: false }, loaded: true, updateSettings: vi.fn() }),
}))
vi.mock('../hooks/useConnectionStatus', () => ({ useConnectionStatus: () => true }))

beforeEach(() => {
  localStorage.clear()
  global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ available: false }) }))
})
afterEach(() => vi.restoreAllMocks())

const renderDashboard = () => render(<Dashboard token="t" onLogout={vi.fn()} onTwoFactorRequired={vi.fn()} isDark={false} toggleDark={vi.fn()} />)

describe('stored dashboard filters', () => {
  it('restores category, online-only and tags after a reload', () => {
    localStorage.setItem('dashboard.category', JSON.stringify('server'))
    localStorage.setItem('dashboard.filters', JSON.stringify({ onlineOnly: true, tags: ['home'] }))
    renderDashboard()
    expect(screen.getByText('NAS')).toBeInTheDocument()
    expect(screen.queryByText('Web')).not.toBeInTheDocument()
    expect(screen.queryByText('App')).not.toBeInTheDocument()
  })

  it('saves changes', async () => {
    renderDashboard()
    await userEvent.click(document.getElementById('filter-menu-toggle-btn'))
    await userEvent.click(document.getElementById('filter-menu-online-only-checkbox'))
    expect(JSON.parse(localStorage.getItem('dashboard.filters'))).toEqual({ onlineOnly: true, tags: [] })
    expect(screen.queryByText('Web')).not.toBeInTheDocument()
  })

  it('ignores invalid values and tags no item has any more', () => {
    localStorage.setItem('dashboard.category', JSON.stringify('nonsense'))
    localStorage.setItem('dashboard.filters', JSON.stringify({ onlineOnly: 'yes', tags: ['gone'] }))
    renderDashboard()
    for (const name of ['NAS', 'Web', 'App']) expect(screen.getByText(name)).toBeInTheDocument()
  })
})

describe('useStoredState', () => {
  it('falls back to the initial value for broken JSON and survives storage errors', () => {
    localStorage.setItem('k', '{broken')
    const { result } = renderHook(() => useStoredState('k', 1))
    expect(result.current[0]).toBe(1)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    act(() => result.current[1](2))
    expect(result.current[0]).toBe(2)
  })
})

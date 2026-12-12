import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import SwitchHookPanel, { hookUrl } from '../components/SwitchHookPanel'

const KEY = 'abcDEF123_-abcDEF123_-abcDEF123_'

function mockFetch(initial) {
  let hook = initial
  global.fetch = vi.fn((url, opts = {}) => {
    if (opts.method === 'POST') hook = { key: 'new-key-0123456789', createdAt: '2026-12-12T13:00:00Z' }
    if (opts.method === 'DELETE') hook = null
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ hook }) })
  })
}

afterEach(() => vi.restoreAllMocks())

describe('SwitchHookPanel', () => {
  it('asks to save first without a saved switch', () => {
    mockFetch(null)
    render(<SwitchHookPanel itemId={null} token="t" />)
    expect(screen.getByText(/Save the switch first/)).toBeInTheDocument()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('creates a key and shows the URLs', async () => {
    mockFetch(null)
    render(<SwitchHookPanel itemId="desk" token="t" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Create API key' }))
    expect(fetch).toHaveBeenLastCalledWith('api/items/desk/switch-hook', expect.objectContaining({ method: 'POST' }))
    // a new key is shown right away
    expect(await screen.findByText('new-key-0123456789')).toBeInTheDocument()
    expect(screen.getByTitle(hookUrl('desk', '/on'))).toBeInTheDocument()
    expect(screen.getByTitle(hookUrl('desk', '/off'))).toBeInTheDocument()
    expect(hookUrl('desk', '/on')).toMatch(/^http:\/\/[^/]+\/api\/hooks\/switch\/desk\/on$/)
  })

  it('hides an existing key until shown, and removes it after confirmation', async () => {
    mockFetch({ key: KEY, createdAt: '2026-12-12T12:00:00Z' })
    render(<SwitchHookPanel itemId="desk" token="t" isServer />)
    await screen.findByText('Switch on')
    expect(screen.queryByText(KEY)).not.toBeInTheDocument()
    expect(screen.getByText(/shuts the server down/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Show' }))
    expect(screen.getByText(KEY)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Remove webhook' }))
    expect(screen.getByText(/stops working/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(fetch).toHaveBeenLastCalledWith('api/items/desk/switch-hook', expect.objectContaining({ method: 'DELETE' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create API key' })).toBeInTheDocument())
  })
})

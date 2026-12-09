import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import SecurityView from '../components/SecurityView'

const stats = {
  available: true,
  proxy: {
    file: { path: '/logs/proxy/access.json', present: true, size: 100, rotations: 0, error: null },
    since: '2026-12-09T13:00:00Z', lines: 2, parse_errors: 0,
    by_status_class: { '2xx': 1, '3xx': 0, '4xx': 1, '5xx': 0, other: 0 },
    rate_limited: 0, top_ips: [{ key: '198.51.100.23', count: 2 }], top_vhosts: [{ key: 'todo.jean-claude.de', count: 2 }],
    last_ts: '2026-12-09T13:00:01Z', last_received: '2026-12-09T13:00:01Z', buffered: 2,
  },
  f2b: { state: 'ok', banned: 1 },
}
const raw = {
  available: true,
  entries: [{ seq: 2, ts: '2026-12-09T13:00:01Z', src_ip: '198.51.100.23', vhost: 'todo.jean-claude.de', method: 'GET', path: '/.env', has_query: true, status: 404 }],
}
const f2b = {
  available: true, state: 'ok', updated_at: new Date().toISOString(), age_s: 5, fail2ban_ok: true,
  jails: [{ name: 'nginx-sec-scan', actions: ['dummy'], log_only: true, currently_failed: 1, total_failed: 4, currently_banned: 1, total_banned: 1, banned_ips: ['198.51.100.23'] }],
}

function mockFetch(responses) {
  global.fetch = vi.fn(url => {
    const key = Object.keys(responses).find(k => url.includes(k))
    return Promise.resolve({ ok: true, json: () => Promise.resolve(responses[key]) })
  })
}

afterEach(() => vi.restoreAllMocks())

describe('SecurityView', () => {
  it('shows raw proxy log lines and counters', async () => {
    mockFetch({ 'security/stats': stats, 'security/raw/proxy': raw, 'security/f2b': f2b })
    render(<SecurityView token="t" onClose={() => {}} />)
    expect(await screen.findByText('/.env')).toBeInTheDocument()
    expect(screen.getByText('404')).toBeInTheDocument()
    expect(global.fetch).toHaveBeenCalledWith('api/security/raw/proxy?limit=200&min_status=0', expect.anything())
  })

  it('asks for errors only when the filter is checked', async () => {
    mockFetch({ 'security/stats': stats, 'security/raw/proxy': raw, 'security/f2b': f2b })
    render(<SecurityView token="t" onClose={() => {}} />)
    await userEvent.click(await screen.findByLabelText(/only status/))
    await waitFor(() => expect(global.fetch).toHaveBeenCalledWith('api/security/raw/proxy?limit=200&min_status=400', expect.anything()))
  })

  it('shows the fail2ban jails with the log-only badge', async () => {
    mockFetch({ 'security/stats': stats, 'security/raw/proxy': raw, 'security/f2b': f2b })
    render(<SecurityView token="t" onClose={() => {}} />)
    await userEvent.click(await screen.findByRole('button', { name: 'fail2ban' }))
    expect(screen.getByText('nginx-sec-scan')).toBeInTheDocument()
    expect(screen.getByText('log only (dummy)')).toBeInTheDocument()
    expect(screen.getAllByText('198.51.100.23').length).toBeGreaterThan(0)
  })

  it('shows "seclog not reachable" when the backend reports it unavailable', async () => {
    const down = { available: false, reason: 'seclog not reachable' }
    mockFetch({ 'security/stats': down, 'security/raw/proxy': down, 'security/f2b': down })
    render(<SecurityView token="t" onClose={() => {}} />)
    expect(await screen.findAllByText('seclog not reachable')).not.toHaveLength(0)
  })
})

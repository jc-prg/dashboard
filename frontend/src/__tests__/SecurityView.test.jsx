import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import SecurityView, { parseSecurityHash } from '../components/SecurityView'
import SecurityBadge from '../components/SecurityBadge'

const alert = {
  id: 7, rule_id: 'auth-bruteforce-ip', group_key: '203.0.113.7', severity: 'medium', status: 'open',
  title: '12 Fehlanmeldungen von 203.0.113.7 (todo)', summary: 'Fehlanmeldungen über Schwelle (todo)',
  first_ts: '2026-12-09T12:00:00Z', last_ts: '2026-12-09T12:04:00Z', count: 12, event_ids: [1],
}
const event = { id: 1, ts: '2026-12-09T12:00:00Z', event: 'auth.failed', severity: 'low', app: 'todo', src_ip: '203.0.113.7', user: 'admin', path: '/api/login', data: {}, tags: [] }

const responses = {
  '/alerts?status=open': { available: true, alerts: [alert] },
  '/alerts/7/ack': { alert: { ...alert, status: 'acked' } },
  '/alerts/7': {
    available: true, alert, events: [event], users: ['admin'], apps: ['todo'],
    ips: [{ ip: '203.0.113.7', n: 12, ip_scope: 'wan', first_seen: '2026-12-09T12:00:00Z', banned: [{ jail: 'nginx-sec-auth', log_only: true }] }],
    rule: { id: 'auth-bruteforce-ip', advice: 'Check fail2ban.', threshold: { count: 10, window: '5m' } },
  },
  '/alerts?': { available: true, alerts: [alert] },
  '/events': { available: true, events: [event], next_cursor: null },
  '/stats': {
    available: true, events_by_severity: { info: 0, low: 5, medium: 1, high: 0, critical: 0 },
    alerts_open: { total: 1, max_severity: 'medium' }, requests: { total: 1234, errors_4xx: 10, errors_5xx: 0 },
    top_ips: [{ ip: '203.0.113.7', ip_scope: 'wan', n: 5, banned: [] }], top_vhosts: [], top_events: [],
    f2b: { state: 'ok', bans_in_range: 2, banned_now: 1, log_only: true }, sources: { total: 3, problems: 0 }, rules_error: null,
  },
  '/settings': {
    available: true, recipients: ['alerts@example.com'], dashboard_url: 'https://ctrl.example.com', smtp_configured: true, mail_enabled: true,
    values: { min_severity: 'medium', immediate_severity: 'high', digest_enabled: true, digest_time: '07:30', digest_empty: true, quiet_hours: '', cooldown_min: 60, max_per_hour: 10 },
    defaults: {}, overridden: [], rule_overrides: {}, mail_status: { state: 'ok', last_ok_at: '2026-12-09T12:00:00Z' }, digest: null,
    rules: [{ id: 'scan-burst', type: 'threshold', severity: 'low', active: true, summary: 'Scan-Welle' }],
  },
  '/test-alert': { alert_id: 42, sent: true, error: null },
  '/timeline': { available: true, bucket: '1h', buckets: [{ t: '2026-12-09T12:00:00Z', info: 0, low: 5, medium: 1, high: 0, critical: 0 }] },
}

function mockFetch(overrides = {}) {
  const all = { ...responses, ...overrides }
  global.fetch = vi.fn((url, opts = {}) => {
    const path = url.replace(/^api\/security/, '')
    const key = Object.keys(all).sort((a, b) => b.length - a.length).find(k => path.startsWith(k))   // most specific first
    const body = key ? all[key] : { error: 'not found' }
    return Promise.resolve({ ok: !!key, status: key ? 200 : 404, json: () => Promise.resolve(body) })
  })
}

beforeEach(() => window.history.replaceState(null, '', '/'))
afterEach(() => vi.restoreAllMocks())

describe('parseSecurityHash', () => {
  it.each([
    ['#security', { tab: 'overview' }],
    ['#security/alerts', { tab: 'alerts' }],
    ['#security/alert/12', { tab: 'alerts', alertId: 12 }],
    ['#security/ip/203.0.113.7', { tab: 'overview', ip: '203.0.113.7' }],
    ['#security/settings', { tab: 'settings' }],
    ['#security/whatever', { tab: 'overview' }],
    ['#other', null],
    ['', null],
  ])('%s', (hash, expected) => {
    expect(parseSecurityHash(hash)).toEqual(expected)
  })
})

describe('SecurityView', () => {
  it('overview shows KPIs, the open alert and the open count on the tab', async () => {
    mockFetch()
    render(<SecurityView token="t" onClose={() => {}} />)
    expect(await screen.findByText('12 Fehlanmeldungen von 203.0.113.7 (todo)')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Alerts (1)' })).toBeInTheDocument()
    expect(screen.getByText((1234).toLocaleString())).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /Events per hour: 6 in total/ })).toBeInTheDocument()
  })

  it('deep link #security/alert/7 opens the alert detail; acknowledge posts the note', async () => {
    window.history.replaceState(null, '', '/#security/alert/7')
    mockFetch()
    render(<SecurityView token="t" onClose={() => {}} />)
    expect(await screen.findByText('Check fail2ban.')).toBeInTheDocument()
    expect(screen.getByText(/nginx-sec-auth \(would ban, log only\)/)).toBeInTheDocument()
    await userEvent.type(screen.getByPlaceholderText('Note (optional)'), 'was me')
    await userEvent.click(screen.getByRole('button', { name: '✓ Acknowledge' }))
    await waitFor(() => expect(global.fetch).toHaveBeenCalledWith('api/security/alerts/7/ack', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ note: 'was me' }),
    })))
    expect(window.location.hash).toBe('#security/alert/7')
  })

  it('alert detail shows its events as in the Events tab; a click opens the full event', async () => {
    window.history.replaceState(null, '', '/#security/alert/7')
    mockFetch()
    render(<SecurityView token="t" onClose={() => {}} />)
    const row = (await screen.findByText('auth.failed')).closest('button')
    expect(within(row).getByText('low')).toBeInTheDocument()            // the event's own severity
    expect(within(row).getByText('todo')).toBeInTheDocument()
    expect(within(row).getByText('203.0.113.7')).toBeInTheDocument()
    expect(within(row).getByText('/api/login')).toBeInTheDocument()
    await userEvent.click(row)
    expect(await screen.findByText(/"event": "auth.failed"/)).toBeInTheDocument()
  })

  it('"Show events" opens the events tab filtered by the alert ip and time window', async () => {
    window.history.replaceState(null, '', '/#security/alert/7')
    mockFetch()
    render(<SecurityView token="t" onClose={() => {}} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Show events →' }))
    expect(await screen.findByRole('button', { name: 'Remove time window' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'IP' })).toHaveValue('203.0.113.7')
    await waitFor(() => expect(global.fetch.mock.calls.some(([u]) => u.includes('/events?')
      && u.includes('src_ip=203.0.113.7') && u.includes(`from=${encodeURIComponent(alert.first_ts)}`)
      && u.includes(`to=${encodeURIComponent(alert.last_ts)}`) && !u.includes('severity'))).toBe(true))
    expect(window.location.hash).toBe('#security/events')
  })

  it('acknowledges selected alerts of the open list at once, reports the ones that did not change', async () => {
    window.history.replaceState(null, '', '/#security/alerts')
    const second = { ...alert, id: 8, title: 'Scan von 198.51.100.23' }
    mockFetch({
      '/alerts?status=open': { available: true, alerts: [alert, second, { ...alert, id: 9, title: 'Third' }] },
      '/alerts/ack': { changed: [7], failed: [{ id: 8, error: 'already acked' }] },
    })
    render(<SecurityView token="t" onClose={() => {}} />)
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Select alert #7' }))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select alert #8' }))
    expect(screen.getByText('2 selected')).toBeInTheDocument()
    await userEvent.type(screen.getByPlaceholderText('Note (optional)'), 'known')
    await userEvent.click(screen.getByRole('button', { name: '✓ Acknowledge' }))
    await waitFor(() => expect(global.fetch).toHaveBeenCalledWith('api/security/alerts/ack', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ ids: [7, 8], note: 'known' }),
    })))
    expect(await screen.findByRole('status')).toHaveTextContent('1 alert acknowledged – 1 not changed (already acked)')
    expect(screen.getByRole('checkbox', { name: 'Select alert #7' })).not.toBeChecked()
    // the header checkbox selects all; nothing selected → no actions
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select all' }))
    expect(screen.getByText('3 selected')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('checkbox', { name: '3 selected' }))
    expect(screen.queryByRole('button', { name: 'Resolve' })).not.toBeInTheDocument()
  })

  it('the acknowledged list only offers resolving, resolved and all offer no selection', async () => {
    window.history.replaceState(null, '', '/#security/alerts')
    mockFetch({ '/alerts?status=acked': { available: true, alerts: [{ ...alert, status: 'acked' }] } })
    render(<SecurityView token="t" onClose={() => {}} />)
    await screen.findByRole('checkbox', { name: 'Select alert #7' })
    await userEvent.click(screen.getByRole('button', { name: 'Acknowledged' }))
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Select alert #7' }))
    expect(screen.getByRole('button', { name: 'Resolve' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '✓ Acknowledge' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Resolved' }))
    await waitFor(() => expect(screen.queryByRole('checkbox')).not.toBeInTheDocument())
  })

  it('an unknown alert id shows "not found"', async () => {
    window.history.replaceState(null, '', '/#security/alert/999')
    mockFetch()
    render(<SecurityView token="t" onClose={() => {}} />)
    expect(await screen.findByText('Alert #999 not found.')).toBeInTheDocument()
  })

  it('colours ips by scope: external blue, router dark green, internal grey', async () => {
    window.history.replaceState(null, '', '/#security/events')
    const ev = (id, src_ip, ip_scope) => ({ ...event, id, src_ip, ip_scope })
    mockFetch({ '/events': { available: true, next_cursor: null, events: [
      ev(1, '203.0.113.7', 'wan'), ev(2, '192.168.178.1', 'router'), ev(3, '172.18.0.5', 'lan'), ev(4, '127.0.0.1', 'loopback'),
    ] } })
    render(<SecurityView token="t" onClose={() => {}} />)
    const cls = async ip => (await screen.findByRole('button', { name: ip })).className
    expect(await cls('203.0.113.7')).toMatch(/text-blue-600/)
    expect(await cls('192.168.178.1')).toMatch(/text-green-800/)
    expect(await cls('172.18.0.5')).toMatch(/text-gray-400/)
    expect(await cls('127.0.0.1')).toMatch(/text-gray-400/)
  })

  it('ip filter: keywords are suggested, Tab completes, the keyword filters by ip_scope', async () => {
    window.history.replaceState(null, '', '/#security/events')
    mockFetch()
    render(<SecurityView token="t" onClose={() => {}} />)
    const ip = await screen.findByRole('textbox', { name: 'IP' })
    await userEvent.type(ip, 'e')
    expect(screen.getByTestId('ip-suggestion')).toHaveTextContent('extern')
    await userEvent.tab()
    expect(ip).toHaveValue('extern')
    expect(ip).toHaveFocus()
    await waitFor(() => expect(global.fetch.mock.calls.some(([u]) => u.includes('/events?') && u.includes('ip_scope=wan') && !u.includes('src_ip'))).toBe(true))
    await userEvent.clear(ip)
    await userEvent.type(ip, 'i')
    await userEvent.tab()
    await waitFor(() => expect(global.fetch.mock.calls.some(([u]) => u.includes(`ip_scope=${encodeURIComponent('lan,loopback')}`))).toBe(true))
    await userEvent.clear(ip)
    await userEvent.type(ip, 'ROUTER')
    expect(screen.queryByTestId('ip-suggestion')).toBeNull()
    await waitFor(() => expect(global.fetch.mock.calls.some(([u]) => u.includes('ip_scope=router'))).toBe(true))
    await userEvent.clear(ip)
    await userEvent.type(ip, '203.0.113.7')
    await waitFor(() => expect(global.fetch.mock.calls.some(([u]) => u.includes('src_ip=203.0.113.7'))).toBe(true))
  })

  it('events tab passes the filters to the api', async () => {
    window.history.replaceState(null, '', '/#security/events')
    mockFetch()
    render(<SecurityView token="t" onClose={() => {}} />)
    expect(await screen.findByText('auth.failed')).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Severity' }), 'high')
    await waitFor(() => expect(global.fetch.mock.calls.some(([u]) => u.includes('/events?') && u.includes('severity=high'))).toBe(true))
  })

  it('expanding an event shows the other events of the same request', async () => {
    window.history.replaceState(null, '', '/#security/events')
    const proxyEv = { ...event, id: 2, source: 'proxy', app: 'proxy', event: 'http.unauthorized', status: 401, request_id: 'abc' }
    const appEv = { ...event, id: 3, source: 'app', app: 'dashboard', event: 'auth.failed', user: 'mallory', request_id: 'abc' }
    mockFetch({
      '/events?request_id=abc': { available: true, events: [appEv, proxyEv], next_cursor: null },
      '/events': { available: true, events: [proxyEv], next_cursor: null },
    })
    render(<SecurityView token="t" onClose={() => {}} />)
    await userEvent.click(await screen.findByText('http.unauthorized'))
    expect(await screen.findByText('Same request (1 more event):')).toBeInTheDocument()
    expect(screen.getByText('app/dashboard')).toBeInTheDocument()
    expect(screen.getByText('mallory')).toBeInTheDocument()
  })

  it('severity ">= medium" asks the api for min_severity', async () => {
    window.history.replaceState(null, '', '/#security/events')
    mockFetch()
    render(<SecurityView token="t" onClose={() => {}} />)
    await screen.findByText('auth.failed')
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Severity' }), '>=medium')
    await waitFor(() => expect(global.fetch.mock.calls.some(([u]) => u.includes('min_severity=medium') && !/[?&]severity=/.test(u))).toBe(true))
  })

  it('shows "seclog not reachable" when the backend reports it unavailable', async () => {
    mockFetch({ '/alerts?status=open': { available: false, reason: 'seclog not reachable' } })
    render(<SecurityView token="t" onClose={() => {}} />)
    expect(await screen.findByText('seclog not reachable', { selector: 'p.font-medium' })).toBeInTheDocument()
  })

  it('closing removes the hash', async () => {
    window.history.replaceState(null, '', '/#security/alerts')
    mockFetch()
    const onClose = vi.fn()
    render(<SecurityView token="t" onClose={onClose} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalled()
    expect(window.location.hash).toBe('')
  })
})

describe('AlertSettings', () => {
  it('shows the recipient read-only, saves changed values and rule overrides via PUT', async () => {
    window.history.replaceState(null, '', '/#security/settings')
    mockFetch()
    render(<SecurityView token="t" onClose={() => {}} />)
    expect(await screen.findByText('alerts@example.com')).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: /recipient/i })).toBeNull()
    await userEvent.type(screen.getByRole('textbox', { name: 'Quiet hours' }), '22:00-07:00')
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Mail mode scan-burst' }), 'never')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(global.fetch).toHaveBeenCalledWith('api/security/settings', expect.objectContaining({ method: 'PUT' })))
    const body = JSON.parse(global.fetch.mock.calls.find(([, o]) => o?.method === 'PUT')[1].body)
    expect(body.values.quiet_hours).toBe('22:00-07:00')
    expect(body.rule_overrides).toEqual({ 'scan-burst': { mode: 'never' } })
    expect(body).not.toHaveProperty('recipients')
  })

  it('the daily digest switch turns the digest off and on; off disables its options', async () => {
    window.history.replaceState(null, '', '/#security/settings')
    mockFetch()
    render(<SecurityView token="t" onClose={() => {}} />)
    const toggle = await screen.findByRole('switch', { name: 'Daily digest' })
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByRole('textbox', { name: 'Digest time' })).toBeDisabled()
    expect(screen.getByRole('checkbox', { name: /also when all is quiet/ })).toBeDisabled()
    expect(screen.getByText(/Off: alerts below/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(global.fetch.mock.calls.some(([, o]) => o?.method === 'PUT')).toBe(true))
    const body = JSON.parse(global.fetch.mock.calls.find(([, o]) => o?.method === 'PUT')[1].body)
    expect(body.values).toMatchObject({ digest_enabled: false, digest_time: '07:30' })

    // the profile "Emergencies only" switches it off, "Calm" on again with the time kept
    await userEvent.click(toggle)
    await userEvent.click(screen.getByRole('button', { name: 'Emergencies only' }))
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    await userEvent.click(screen.getByRole('button', { name: 'Calm (recommended)' }))
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('textbox', { name: 'Digest time' })).toHaveValue('07:30')
  })

  it('test mail button posts the severity and links the test alert', async () => {
    window.history.replaceState(null, '', '/#security/settings')
    mockFetch()
    render(<SecurityView token="t" onClose={() => {}} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Send test mail' }))
    expect(await screen.findByRole('button', { name: 'test alert #42' })).toBeInTheDocument()
    expect(global.fetch).toHaveBeenCalledWith('api/security/test-alert', expect.objectContaining({ method: 'POST', body: JSON.stringify({ severity: 'high' }) }))
  })
})

describe('SecurityBadge', () => {
  it('warns when the alert mails fail, even without open alerts', async () => {
    mockFetch({ '/alerts?status=open': { available: true, alerts: [], mail: { state: 'failing' } } })
    const onClick = vi.fn()
    render(<SecurityBadge token="t" onClick={onClick} />)
    await userEvent.click(await screen.findByRole('button', { name: /Mail failing/ }))
    expect(window.location.hash).toBe('#security/settings')
    expect(onClick).toHaveBeenCalled()
  })

  it('shows the number of open alerts and the highest severity', async () => {
    mockFetch({ '/alerts?status=open': { available: true, alerts: [alert, { ...alert, id: 8, severity: 'high' }] } })
    render(<SecurityBadge token="t" onClick={() => {}} />)
    const badge = await screen.findByRole('button', { name: '2 open security alerts, highest severity high' })
    expect(within(badge).getByText('2')).toBeInTheDocument()
  })

  it('opens Security > Alerts on click', async () => {
    window.location.hash = ''
    mockFetch({ '/alerts?status=open': { available: true, alerts: [alert] } })
    const onClick = vi.fn()
    render(<SecurityBadge token="t" onClick={onClick} />)
    await userEvent.click(await screen.findByRole('button', { name: /open security alerts/ }))
    expect(window.location.hash).toBe('#security/alerts')
    expect(onClick).toHaveBeenCalled()
  })

  it('shows a green OK without open alerts that opens the overview', async () => {
    window.location.hash = '#security/events'
    mockFetch({ '/alerts?status=open': { available: true, alerts: [] } })
    const onClick = vi.fn()
    render(<SecurityBadge token="t" onClick={onClick} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Security OK, no open alerts' }))
    expect(window.location.hash).toBe('#security')
    expect(onClick).toHaveBeenCalled()
  })

  it('opens a menu with the Security sheets on right click', async () => {
    window.location.hash = ''
    mockFetch({ '/alerts?status=open': { available: true, alerts: [alert] } })
    const onClick = vi.fn()
    render(<SecurityBadge token="t" onClick={onClick} />)
    const badge = await screen.findByRole('button', { name: /open security alerts/ })
    await userEvent.pointer({ keys: '[MouseRight]', target: badge })
    const menu = screen.getByRole('menu', { name: 'Security' })
    expect(within(menu).getAllByRole('menuitem').map(b => b.textContent)).toEqual(['Overview', 'Alerts', 'Events', 'Sources', 'Settings'])
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Events' }))
    expect(window.location.hash).toBe('#security/events')
    expect(onClick).toHaveBeenCalled()
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('closes the menu with Escape', async () => {
    mockFetch({ '/alerts?status=open': { available: true, alerts: [] } })
    render(<SecurityBadge token="t" onClick={() => {}} />)
    await userEvent.pointer({ keys: '[MouseRight]', target: await screen.findByRole('button', { name: /Security OK/ }) })
    expect(screen.getByRole('menu')).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('is hidden when seclog is down', async () => {
    mockFetch({ '/alerts?status=open': { available: false } })
    const { container } = render(<SecurityBadge token="t" onClick={() => {}} />)
    await waitFor(() => expect(global.fetch).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
  })
})

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import Dashboard from '../components/Dashboard'
import ItemFormModal from '../components/ItemFormModal'
import SecurityView from '../components/SecurityView'
import ItemDetailsModal from '../components/ItemDetailsModal'

// Every element id is unique and follows <area>-<element>[-<type>] in kebab case,
// so it identifies the element in the HTML source (see CLAUDE.md, Frontend).
const ID_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/

function expectUniqueIds() {
  const ids = [...document.querySelectorAll('[id]')].map(e => e.id)
  expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([])
  expect(ids.filter(id => !ID_PATTERN.test(id))).toEqual([])
  return ids
}

const nasMgmt = {
  type: 'ssh-server', host: '10.0.0.5', port: 22, user: 'u', sshKey: 'k', os: 'linux', checkInterval: 60,
  storageWarnings: [{ mount: '/', percent: 90 }], storageMonitoring: [{ path: '/srv', maxGb: 10 }],
}
const nas = {
  id: 'nas', name: 'NAS', category: 'server', status: 'online', tags: ['home'], url: 'http://nas', actions: ['reboot'],
  managementInfo: nasMgmt,
  powerSwitchConfig: { gatewayId: 'zb', device: 'Plug2', schedule: [{ time: '07:00', days: ['mon', 'tue'], action: 'on' }] },
  powerSwitch: { gatewayId: 'zb', device: 'Plug2', state: 'ON' },
}
const gateway = {
  id: 'zb', name: 'Zigbee2MQTT', category: 'zigbee-gateway', status: 'online', url: 'http://10.0.0.2:8181', tags: [],
  managementInfo: null, zigbeeConfig: { tokenFile: '' }, zigbee: { connected: true, switches: [] },
}
const app = {
  id: 'app', name: 'App', category: 'project', status: 'offline', url: 'http://app', tags: ['home'], actions: ['restart'],
  managementInfo: { type: 'ssh-compose', serverId: 'nas', composeDir: '/srv/app' },
}
const items = [nas, gateway, app]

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

const alert = {
  id: 7, rule_id: 'scan-burst', severity: 'medium', status: 'open', title: 'Scan', summary: 'Scan',
  first_ts: '2026-12-09T12:00:00Z', last_ts: '2026-12-09T12:04:00Z', count: 3,
  origin: 'ssh-audit', group_key: 'nas', report: '# Report\n\n| a |\n|---|\n| 1 |', report_ts: '2026-12-09T12:04:00Z',
}
const event = { id: 1, ts: '2026-12-09T12:00:00Z', event: 'http.scan', severity: 'low', app: 'web', src_ip: '203.0.113.7', data: {} }
const security = {
  '/alerts/7': {
    available: true, alert, events: [event], users: [], apps: ['web'], rule: { id: 'scan-burst', advice: 'Check.' },
    ips: [{ ip: '203.0.113.7', n: 3, ip_scope: 'wan', first_seen: '2026-12-09T12:00:00Z', banned: [] }],
  },
  '/alerts': { available: true, alerts: [alert] },
  '/events': { available: true, events: [event], next_cursor: null },
  '/stats': {
    available: true, events_by_severity: { info: 0, low: 1, medium: 0, high: 0, critical: 0 },
    alerts_open: { total: 1, max_severity: 'medium' }, requests: { total: 10 },
    top_ips: [{ ip: '203.0.113.7', ip_scope: 'wan', n: 1, banned: [] }], top_vhosts: [],
    f2b: { state: 'ok', bans_in_range: 0 }, sources: { problems: 0 },
  },
  '/timeline': { available: true, bucket: '1h', buckets: [{ t: '2026-12-09T12:00:00Z', info: 0, low: 1, medium: 0, high: 0, critical: 0 }] },
  '/sources': {
    available: true, sources: [{ app: 'web', path: '/logs/a.log', state: 'ok', normalizer: 'nginx-json', lines: 1 }],
    rules: { loaded_at: '2026-12-09T12:00:00Z', classify: [], detect: [{ id: 'scan-burst', type: 'threshold', active: true }] }, learning: [],
  },
  '/f2b': { available: true, state: 'ok', updated_at: '2026-12-09T12:00:00Z', fail2ban_ok: true, jails: [] },
  '/settings': {
    available: true, recipients: ['a@example.com'], dashboard_url: 'https://x', smtp_configured: true, mail_enabled: true,
    values: { min_severity: 'medium', immediate_severity: 'high', digest_enabled: true, digest_time: '07:30', digest_empty: true, quiet_hours: '', cooldown_min: 60, max_per_hour: 10 },
    overridden: [], rule_overrides: {}, mail_status: { state: 'ok', last_ok_at: '2026-12-09T12:00:00Z' },
    rules: [{ id: 'scan-burst', type: 'threshold', severity: 'low', active: true, summary: 'Scan' }],
  },
  '/ip/': {
    available: true, ip_scope: 'wan', total: 1, banned: [], by_event: [{ event: 'http.scan', n: 1 }], alerts: [alert], events: [event],
  },
}

function mockFetch() {
  global.fetch = vi.fn(url => {
    if (url.startsWith('api/security')) {
      const path = url.replace(/^api\/security/, '')
      const key = Object.keys(security).sort((a, b) => b.length - a.length).find(k => path.startsWith(k))
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(key ? security[key] : { available: true, apps: [], vhosts: [] }) })
    }
    if (url === 'api/items/zb/zigbee/devices') {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ devices: [{ name: 'Plug2', state: 'ON' }] }) })
    }
    if (url.startsWith('api/items/nas/power-history')) {
      const t = Date.now() - 3600000
      return Promise.resolve({ ok: true, json: () => Promise.resolve({
        available: true, hours: 24, bucketSeconds: 300, start: t - 86400000, end: Date.now(), since: t,
        points: [{ t, avg: 40, max: 55 }, { t: t + 300000, avg: 42, max: 50 }],
        stats: { current: 42, avg: 41, max: 55, kwh: 0.05 },
      }) })
    }
    if (url === 'api/items/nas/switch-hook') {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ hook: { key: 'k'.repeat(32), createdAt: '2026-12-12T12:00:00Z' } }) })
    }
    if (url === 'api/alert-hooks') {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ hooks: [{ name: 'ssh-audit', createdAt: '2026-12-12T12:00:00Z', lastUsedAt: null }] }) })
    }
    if (url === 'api/items/nas/details') {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ storageList: [{ mount: '/data', value: '10%|1G|10G' }] }) })
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ icon: null }) })
  })
}

beforeEach(() => { window.history.replaceState(null, '', '/'); mockFetch() })
afterEach(() => vi.restoreAllMocks())

describe('element ids', () => {
  it('dashboard with several items, open menus and the delete confirmation', async () => {
    render(<Dashboard token="t" onLogout={vi.fn()} onTwoFactorRequired={vi.fn()} isDark={false} toggleDark={vi.fn()} />)
    await screen.findByRole('button', { name: /open security alert/ })
    // the menus close each other (outside click), so check them one by one
    const ids = new Set(expectUniqueIds())
    for (const menu of ['header-menu', 'filter-menu', 'category-filter-menu']) {
      await userEvent.click(document.getElementById(`${menu}-toggle-btn`))
      expectUniqueIds().forEach(id => ids.add(id))
    }
    expect([...ids]).toEqual(expect.arrayContaining([
      'dashboard-header', 'dashboard-main', 'dashboard-item-grid', 'header-menu-logout-btn',
      'filter-menu-online-only-checkbox', 'category-filter-server-btn', 'category-filter-menu-tool-btn', 'security-badge-alerts-btn',
    ]))
  })

  it('edit dialog on every sheet', async () => {
    render(<ItemFormModal item={nas} token="t" servers={[nas]} gateways={[gateway]} onSave={vi.fn()} onDelete={vi.fn()} onClose={vi.fn()} />)
    const ids = new Set()
    for (const tab of screen.getAllByRole('tab')) {
      await userEvent.click(tab)
      if (tab.textContent === 'Switch') await screen.findByText('Switch on') // webhook panel loads its key
      expectUniqueIds().forEach(id => ids.add(id))
    }
    await userEvent.click(document.getElementById('item-form-delete-btn'))
    expectUniqueIds().forEach(id => ids.add(id))
    expect([...ids]).toEqual(expect.arrayContaining([
      'item-form-name-input', 'item-form-switch-test-toggle', 'item-form-switch-schedule-add-btn',
      'item-form-mgmt-host-input', 'item-form-storage-warnings-add-btn', 'item-form-delete-btn-confirm-ok-btn',
      'item-form-switch-hook-on-copy-btn', 'item-form-switch-hook-regenerate-btn',
    ]))
  })

  it('edit dialog of a gateway and a new item', async () => {
    const { unmount } = render(<ItemFormModal item={gateway} token="t" servers={[nas]} gateways={[gateway]} onSave={vi.fn()} onClose={vi.fn()} />)
    await userEvent.click(screen.getByRole('tab', { name: 'Switches' }))
    expect(expectUniqueIds()).toContain('item-form-token-file-input')
    unmount()
    render(<ItemFormModal item={null} token="t" servers={[nas]} gateways={[gateway]} onSave={vi.fn()} onClose={vi.fn()} />)
    expect(expectUniqueIds()).toContain('item-form-name-input')
  })

  it('details dialog on every sheet', async () => {
    const item = { ...nas, powerSwitch: { ...nas.powerSwitch, power: 42, hasPowerHistory: true } }
    render(<ItemDetailsModal item={item} token="t" onAction={vi.fn()} onSwitch={vi.fn()} onEdit={vi.fn()} onClose={vi.fn()} />)
    const ids = new Set(expectUniqueIds())
    await userEvent.click(document.getElementById('item-details-tab-usage'))
    await screen.findByRole('heading', { name: 'CPU & memory' })
    expectUniqueIds().forEach(id => ids.add(id))
    await userEvent.click(document.getElementById('item-details-tab-power'))
    await screen.findByText('Energy')
    expectUniqueIds().forEach(id => ids.add(id))
    expect([...ids]).toEqual(expect.arrayContaining([
      'item-details-overview-sheet', 'item-details-usage-sheet', 'item-details-usage-refresh-btn',
      'item-details-power-sheet', 'item-details-power-schedule-list', 'item-details-power-chart', 'item-details-power-range-7d-btn',
    ]))
  })

  it('security view on every tab, alert detail and ip details', async () => {
    render(<SecurityView token="t" onClose={vi.fn()} />)
    await screen.findByText('Top IPs')
    for (const tab of ['overview', 'alerts', 'events', 'sources', 'settings']) {
      await userEvent.click(document.getElementById(`security-tab-${tab}`))
      await waitFor(() => expect(document.getElementById('security-panel').children.length).toBeGreaterThan(0))
      expectUniqueIds()
    }
    window.history.replaceState(null, '', '/')
    await userEvent.click(document.getElementById('security-tab-alerts'))
    await userEvent.click(await screen.findByRole('button', { name: /Scan/ }))
    await screen.findByText('Check.')
    await userEvent.click(screen.getAllByRole('button', { name: '203.0.113.7' })[0])
    await screen.findByText('Latest events')
    expect(expectUniqueIds()).toEqual(expect.arrayContaining(['security-alert-detail-ack-btn', 'security-alert-detail-report', 'security-alert-detail-report-download-btn', 'security-ip-modal']))
  })
})

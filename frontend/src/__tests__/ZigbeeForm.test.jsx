import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ItemFormModal from '../components/ItemFormModal'

afterEach(() => vi.restoreAllMocks())

const gateway = {
  id: 'zb', name: 'Zigbee2MQTT', category: 'zigbee-gateway', url: 'http://10.0.0.2:8181', tags: [],
  managementInfo: null,
  zigbeeConfig: { tokenFile: '' },
  zigbee: {
    connected: true,
    switches: [{ device: 'Plug2', name: 'NAS', serverId: 'nas', serverName: 'NAS', serverOnline: true, state: 'ON', power: 12, available: true }],
  },
}
const gateways = [gateway]
const nasMgmt = { type: 'ssh-server', host: '10.0.0.5', port: 22, user: 'u', sshKey: 'k', os: 'linux' }
const nas = {
  id: 'nas', name: 'NAS', category: 'server', status: 'online', tags: [],
  managementInfo: nasMgmt, powerSwitchConfig: { gatewayId: 'zb', device: 'Plug2' },
}
const desk = { id: 'desk', name: 'Desk', category: 'workplace', status: 'offline', tags: [], managementInfo: null, powerSwitchConfig: null }
const servers = [nas]

function mockFetch() {
  global.fetch = vi.fn((url, opts) => {
    if (url === 'api/items/zb/zigbee/devices') {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ connected: true, devices: [{ name: 'Plug1', state: 'OFF' }, { name: 'Plug2', state: 'ON' }] }) })
    }
    if (opts?.method === 'POST' && url.startsWith('api/items/zb/zigbee/devices/')) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ state: url.endsWith('/on') ? 'ON' : 'OFF' }) })
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ icon: null }) })
  })
}

async function openSwitch(item, props = {}) {
  render(<ItemFormModal item={item} token="t" servers={servers} gateways={gateways} onSave={vi.fn()} onClose={vi.fn()} {...props} />)
  await userEvent.click(screen.getByRole('tab', { name: 'Switch' }))
}

describe('Switch sheet of servers and workplaces', () => {
  it('adds a switch to a workplace, tests it and saves it', async () => {
    mockFetch()
    const onSave = vi.fn().mockResolvedValue()
    await openSwitch(desk, { onSave })
    expect(screen.getAllByRole('tab').map(t => t.textContent)).toEqual(['Main', 'Switch'])
    await userEvent.click(screen.getByRole('button', { name: '+ Add switch' }))
    // the only gateway is preselected
    expect(screen.getByRole('combobox', { name: 'Gateway' })).toHaveValue('zb')
    await userEvent.type(screen.getByRole('combobox', { name: 'Device' }), 'Plug1')
    const toggle = screen.getByRole('switch', { name: 'Test Plug1' })
    await waitFor(() => expect(toggle).toBeEnabled())
    await userEvent.click(toggle)
    expect(global.fetch).toHaveBeenCalledWith('api/items/zb/zigbee/devices/Plug1/on', expect.objectContaining({ method: 'POST' }))
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'))
    expect(screen.getByText('Plug1 switched on')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(onSave.mock.calls[0][0].power_switch).toEqual({ gateway_id: 'zb', device: 'Plug1' })
  })

  it('does not cut the power of its own server while it is online', async () => {
    mockFetch()
    await openSwitch(nas)
    const toggle = await screen.findByRole('switch', { name: 'Test Plug2' })
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'))
    await userEvent.click(toggle)
    expect(screen.getByText(/NAS is online – use the power button/)).toBeInTheDocument()
    expect(global.fetch).not.toHaveBeenCalledWith(expect.stringContaining('/Plug2/off'), expect.anything())
  })

  it('removes the switch', async () => {
    mockFetch()
    const onSave = vi.fn().mockResolvedValue()
    await openSwitch(nas, { onSave })
    await userEvent.click(screen.getByRole('button', { name: 'Remove switch' }))
    expect(screen.getByRole('button', { name: '+ Add switch' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(onSave.mock.calls[0][0]).not.toHaveProperty('power_switch')
  })

  it('requires a device and disables the test for unknown devices', async () => {
    mockFetch()
    const onSave = vi.fn()
    await openSwitch(desk, { onSave })
    await userEvent.click(screen.getByRole('button', { name: '+ Add switch' }))
    await userEvent.type(screen.getByRole('combobox', { name: 'Device' }), 'Unknown')
    expect(screen.getByRole('switch', { name: 'Test Unknown' })).toBeDisabled()
    await userEvent.clear(screen.getByRole('combobox', { name: 'Device' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByText('Required')).toBeInTheDocument()
  })

  it('asks for a gateway item when there is none', async () => {
    mockFetch()
    await openSwitch(desk, { gateways: [] })
    expect(screen.getByText(/Add a "Tool: Zigbee" item/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '+ Add switch' })).not.toBeInTheDocument()
  })
})

describe('workplace items', () => {
  it('only have the main and switch sheets, without URL or health check', async () => {
    mockFetch()
    const onSave = vi.fn().mockResolvedValue()
    render(<ItemFormModal token="t" servers={servers} gateways={gateways} onSave={onSave} onClose={vi.fn()} />)
    await userEvent.type(screen.getByPlaceholderText('My API'), 'Desk')
    await userEvent.selectOptions(screen.getByDisplayValue('Project'), 'workplace')
    expect(screen.getAllByRole('tab').map(t => t.textContent)).toEqual(['Main', 'Switch'])
    expect(screen.queryByPlaceholderText('https://api.example.com')).not.toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Letter' })).toBeChecked()
    await userEvent.click(screen.getByRole('button', { name: 'Add item' }))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ name: 'Desk', category: 'workplace', security_sources: [] }))
    expect(onSave.mock.calls[0][0]).not.toHaveProperty('url')
    expect(onSave.mock.calls[0][0]).not.toHaveProperty('management')
  })
})

describe('zigbee gateway sheets', () => {
  it('lists the connected devices read-only with a hint', async () => {
    mockFetch()
    render(<ItemFormModal item={gateway} token="t" servers={servers} gateways={gateways} onSave={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getAllByRole('tab').map(t => t.textContent)).toEqual(['Main', 'Switches', 'Remote Mgmt.', 'Security'])
    await userEvent.click(screen.getByRole('tab', { name: 'Switches' }))
    const list = screen.getByRole('list')
    expect(within(list).getByText('NAS')).toBeInTheDocument()
    expect(within(list).getByText('Plug2 · on')).toBeInTheDocument()
    expect(within(list).queryByRole('button')).not.toBeInTheDocument()
    expect(screen.getByText(/open a server .* or workplace/)).toBeInTheDocument()
  })

  it('saves the token file next to the remote management', async () => {
    mockFetch()
    const onSave = vi.fn().mockResolvedValue()
    render(<ItemFormModal item={gateway} token="t" servers={servers} gateways={gateways} onSave={onSave} onClose={vi.fn()} />)
    await userEvent.click(screen.getByRole('tab', { name: 'Remote Mgmt.' }))
    await userEvent.click(screen.getByRole('radio', { name: 'SSH + Compose' }))
    await userEvent.selectOptions(screen.getByDisplayValue('Select a server…'), 'nas')
    await userEvent.type(screen.getByPlaceholderText('/home/pi/apps/my-api'), '/opt/z2m')
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    const body = onSave.mock.calls[0][0]
    expect(body.zigbee).toEqual({})
    expect(body).not.toHaveProperty('power_switch')
    expect(body.management).toMatchObject({ type: 'ssh-compose', server_id: 'nas', compose_dir: '/opt/z2m' })
  })
})

describe('delete in the edit dialog', () => {
  it('deletes the item after confirmation and closes the dialog', async () => {
    mockFetch()
    const onDelete = vi.fn().mockResolvedValue()
    const onClose = vi.fn()
    render(<ItemFormModal item={desk} token="t" servers={servers} gateways={gateways} onSave={vi.fn()} onDelete={onDelete} onClose={onClose} />)
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(onDelete).not.toHaveBeenCalled()
    const dialog = screen.getByText('Delete item').closest('div.rounded-xl')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    expect(onDelete).toHaveBeenCalledWith('desk')
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })

  it('is not shown when adding an item', () => {
    render(<ItemFormModal token="t" servers={servers} gateways={gateways} onSave={vi.fn()} onDelete={vi.fn()} onClose={vi.fn()} />)
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()
  })
})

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
    expect(onSave.mock.calls[0][0].power_switch).toEqual({ gateway_id: 'zb', device: 'Plug1', schedule: [] })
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
    expect(screen.getByText(/open a server or workplace/)).toBeInTheDocument()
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

describe('dialog footer', () => {
  it('keeps the labels as accessible names next to the phone icons', () => {
    render(<ItemFormModal item={desk} token="t" servers={servers} gateways={gateways} onSave={vi.fn()} onSaveCopy={vi.fn()} onDelete={vi.fn()} onClose={vi.fn()} />)
    for (const name of ['Delete', 'Save as copy', 'Cancel', 'Save changes']) {
      const button = screen.getByRole('button', { name })
      expect(button).toHaveAttribute('title', name)
      expect(button.querySelector('svg')).not.toBeNull()
    }
  })
})

describe('switch schedule', () => {
  it('adds daily and weekday events and saves them', async () => {
    mockFetch()
    const onSave = vi.fn().mockResolvedValue()
    await openSwitch(nas, { onSave })
    expect(screen.getByText(/Off shuts the server down over SSH first/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '+ Add event' }))
    await userEvent.click(screen.getByRole('button', { name: '+ Add event' }))
    const times = screen.getAllByLabelText('Time')
    await userEvent.type(times[0], '07:30')
    await userEvent.type(times[1], '18:00')
    // second event: only Monday and Friday
    const dailies = screen.getAllByRole('button', { name: 'Daily' })
    await userEvent.click(dailies[1])
    const groups = screen.getAllByRole('group', { name: 'Weekdays' })
    await userEvent.click(within(groups[1]).getByRole('button', { name: 'mon' }))
    await userEvent.click(within(groups[1]).getByRole('button', { name: 'fri' }))
    expect(screen.getAllByLabelText('Action').map(s => s.value)).toEqual(['on', 'off'])
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(onSave.mock.calls[0][0].power_switch.schedule).toEqual([
      { time: '07:30', days: 'daily', action: 'on' },
      { time: '18:00', days: ['mon', 'fri'], action: 'off' },
    ])
  })

  it('loads saved events and requires a time and a day', async () => {
    mockFetch()
    const onSave = vi.fn()
    const item = { ...nas, powerSwitchConfig: { gatewayId: 'zb', device: 'Plug2', schedule: [{ time: '22:00', days: ['sat'], action: 'off' }] } }
    await openSwitch(item, { onSave })
    expect(screen.getByLabelText('Time')).toHaveValue('22:00')
    expect(screen.getByRole('button', { name: 'sat' })).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(screen.getByRole('button', { name: 'sat' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByText('22:00: choose at least one day')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Remove event' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(onSave.mock.calls[0][0].power_switch.schedule).toEqual([])
  })
})

describe('URL field', () => {
  it('is optional for servers and required for projects', async () => {
    const onSave = vi.fn().mockResolvedValue()
    render(<ItemFormModal token="t" servers={servers} gateways={gateways} onSave={onSave} onClose={vi.fn()} />)
    await userEvent.type(screen.getByPlaceholderText('My API'), 'Box')
    await userEvent.click(screen.getByRole('button', { name: 'Add item' }))
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByText('Required')).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByDisplayValue('Project'), 'server')
    await userEvent.click(screen.getByRole('button', { name: 'Add item' }))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ name: 'Box', category: 'server' }))
    expect(onSave.mock.calls[0][0]).not.toHaveProperty('url')
  })
})

describe('Switch sheet visibility', () => {
  it('is shown for new servers without management, before a switch is connected', async () => {
    mockFetch()
    const onSave = vi.fn().mockResolvedValue()
    render(<ItemFormModal token="t" servers={servers} gateways={gateways} onSave={onSave} onClose={vi.fn()} />)
    expect(screen.queryByRole('tab', { name: 'Switch' })).not.toBeInTheDocument()
    await userEvent.type(screen.getByPlaceholderText('My API'), 'Box')
    await userEvent.selectOptions(screen.getByDisplayValue('Project'), 'server')
    await userEvent.click(screen.getByRole('tab', { name: 'Switch' }))
    expect(screen.getByText(/No power switch connected/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '+ Add switch' }))
    await userEvent.type(screen.getByRole('combobox', { name: 'Device' }), 'Plug1')
    await userEvent.click(screen.getByRole('button', { name: 'Add item' }))
    expect(onSave.mock.calls[0][0]).toMatchObject({ category: 'server', power_switch: { gateway_id: 'zb', device: 'Plug1' } })
    expect(onSave.mock.calls[0][0]).not.toHaveProperty('management')
  })
})

describe('shutdown announcement on the Switch sheet', () => {
  it('saves the lead time, downloads install.sh and runs the test', async () => {
    mockFetch()
    const base = global.fetch
    global.fetch = vi.fn((url, opts) => {
      if (url === 'api/shutdown-setup/linux' || url === 'api/shutdown-setup/linux/uninstall') return Promise.resolve({ ok: true, blob: () => Promise.resolve(new Blob(['#!/bin/sh'])) })
      if (url === 'api/items/nas/shutdown-test') {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ success: true, output: 'desktop: dialog shown (u, wayland); terminals: announced' }) })
      }
      return base(url, opts)
    })
    URL.createObjectURL = vi.fn(() => 'blob:x')
    URL.revokeObjectURL = vi.fn()
    const onSave = vi.fn().mockResolvedValue()
    await openSwitch({ ...nas, powerSwitchConfig: { ...nas.powerSwitchConfig, shutdownWarning: 2 } }, { onSave })

    const select = screen.getByRole('combobox', { name: 'Lead time' })
    expect(select).toHaveValue('2')
    expect(within(select).getAllByRole('option').map(o => o.textContent)).toEqual(['1 min', '2 min', '3 min', '4 min', '5 min'])
    expect(screen.getByText(/a dialog on the GNOME desktop/)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Download install.sh (Linux)' }))
    expect(global.fetch).toHaveBeenCalledWith('api/shutdown-setup/linux', expect.objectContaining({ headers: { Authorization: 'Basic t' } }))
    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalled())

    await userEvent.click(screen.getByRole('button', { name: 'Download uninstall.sh (Linux)' }))
    expect(global.fetch).toHaveBeenCalledWith('api/shutdown-setup/linux/uninstall', expect.objectContaining({ headers: { Authorization: 'Basic t' } }))
    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledTimes(2))
    expect(screen.getByText(/and zenity, if install.sh installed it/)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Test announcement' }))
    expect(await screen.findByText(/Test sent: desktop: dialog shown/)).toBeInTheDocument()

    await userEvent.selectOptions(select, '5')
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(onSave.mock.calls[0][0].power_switch).toMatchObject({ shutdown_warning: 5 })
  })

  it('has no lead time for windows servers and no test before the SSH settings are saved', async () => {
    mockFetch()
    const onSave = vi.fn().mockResolvedValue()
    await openSwitch({ ...nas, managementInfo: { ...nasMgmt, os: 'windows' } }, { onSave })
    expect(screen.getByText(/shut down without an announcement/)).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Lead time' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(onSave.mock.calls[0][0].power_switch).not.toHaveProperty('shutdown_warning')
  })

  it('offers the macOS install.sh and uninstall.sh', async () => {
    mockFetch()
    await openSwitch({ ...nas, managementInfo: { ...nasMgmt, os: 'macos' } })
    expect(screen.getByRole('button', { name: 'Download install.sh (macOS)' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Download uninstall.sh (macOS)' })).toBeInTheDocument()
    expect(screen.getByText(/sshd-keygen-wrapper wants to control System Events/)).toBeInTheDocument()
  })
})

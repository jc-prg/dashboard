import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ItemFormModal from '../components/ItemFormModal'

afterEach(() => vi.restoreAllMocks())

const gateway = {
  id: 'zb', name: 'Zigbee2MQTT', category: 'zigbee-gateway', url: 'http://10.0.0.2:8181', tags: [],
  managementInfo: { type: 'zigbee-gateway', tokenFile: '', switches: [{ device: 'Plug1', name: '', serverId: '' }, { device: 'Plug2', name: '', serverId: 'nas' }] },
}
const servers = [{ id: 'nas', name: 'NAS', status: 'online', managementInfo: { type: 'ssh-server' } }]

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

async function openSwitches(props = {}) {
  render(<ItemFormModal item={gateway} token="t" servers={servers} onSave={vi.fn()} onClose={vi.fn()} {...props} />)
  await userEvent.click(screen.getByRole('tab', { name: 'Switches' }))
}

describe('zigbee switches test toggle', () => {
  it('switches a device and shows the new state', async () => {
    mockFetch()
    await openSwitches()
    const toggle = await screen.findByRole('switch', { name: 'Test Plug1' })
    await waitFor(() => expect(toggle).toBeEnabled())
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    await userEvent.click(toggle)
    expect(global.fetch).toHaveBeenCalledWith('api/items/zb/zigbee/devices/Plug1/on', expect.objectContaining({ method: 'POST' }))
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'))
    expect(screen.getByText('Plug1 switched on')).toBeInTheDocument()
  })

  it('does not cut the power of a linked server that is online', async () => {
    mockFetch()
    await openSwitches()
    const toggle = await screen.findByRole('switch', { name: 'Test Plug2' })
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'))
    await userEvent.click(toggle)
    expect(screen.getByText(/NAS is online – use the power button/)).toBeInTheDocument()
    expect(global.fetch).not.toHaveBeenCalledWith(expect.stringContaining('/Plug2/off'), expect.anything())
  })

  it('is disabled for devices the gateway does not know', async () => {
    mockFetch()
    await openSwitches()
    await userEvent.click(screen.getByRole('button', { name: '+ Add switch' }))
    const inputs = screen.getAllByRole('combobox', { name: 'Device' })
    await userEvent.type(inputs[inputs.length - 1], 'Unknown')
    expect(screen.getByRole('switch', { name: 'Test Unknown' })).toBeDisabled()
  })
})

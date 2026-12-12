import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ItemDetailsModal, { detailSheets, iconOpensDetails } from '../components/ItemDetailsModal'
import IconCard from '../components/IconCard'

const sw = { gatewayId: 'zb', gatewayName: 'Zigbee', device: 'Plug1', state: 'ON', available: true, power: null }
const desk = {
  id: 'desk', name: 'Desk', category: 'workplace', status: 'online', tags: [], actions: [],
  powerSwitch: sw, powerSwitchConfig: { gatewayId: 'zb', device: 'Plug1', schedule: [{ time: '07:30', days: ['mon', 'tue', 'wed', 'thu', 'fri'], action: 'on' }] },
}
const nas = { id: 'nas', name: 'NAS', category: 'server', status: 'online', url: 'http://nas', tags: [], actions: ['reboot'], managementInfo: { type: 'ssh-server', host: 'h', user: 'u' } }
const app = { id: 'app', name: 'App', category: 'project', status: 'online', url: 'http://app', tags: [], actions: [] }

beforeEach(() => {
  global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ distro: 'Debian 12', kernel: '6.1.0', cpuUsage: '3%', storageList: [] }) }))
})
afterEach(() => vi.restoreAllMocks())

const open = item => render(<ItemDetailsModal item={item} token="t" onAction={vi.fn()} onSwitch={vi.fn()} onEdit={vi.fn()} onClose={vi.fn()} />)

describe('details sheets', () => {
  it('picks the sheets per item', () => {
    expect(detailSheets(desk)).toEqual(['overview', 'power'])
    expect(detailSheets(nas)).toEqual(['overview', 'usage'])
    expect(detailSheets({ ...nas, powerSwitch: sw })).toEqual(['overview', 'usage', 'power'])
    expect(detailSheets(app)).toEqual(['overview'])
    expect([desk, nas, app].map(iconOpensDetails)).toEqual([true, true, false])
  })

  it('shows the power sheet of a workplace with its schedule', async () => {
    open(desk)
    expect(screen.getAllByRole('tab').map(t => t.textContent)).toEqual(['Overview', 'Power'])
    await userEvent.click(screen.getByRole('tab', { name: 'Power' }))
    expect(screen.getByText(/Mon–Fri/)).toBeInTheDocument()
    expect(screen.getByText('switch on')).toBeInTheDocument()
    expect(screen.getByText(/does not report its power consumption/)).toBeInTheDocument()
  })

  it('shows OS details on the overview and usage on its sheet, without the warning thresholds', async () => {
    open({ ...nas, managementInfo: { ...nas.managementInfo, os: 'linux', cpuWarning: 80 } })
    expect(await screen.findByText('Debian 12')).toBeInTheDocument()
    expect(screen.getByText('6.1.0')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'System' })).toBeInTheDocument()
    expect(screen.queryByText('CPU warning')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: 'Usage' }))
    expect(screen.getByText('CPU (warn ≥ 80%)')).toBeInTheDocument()
    // one request for both sheets
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('keeps the single view without tabs for other items', () => {
    open(app)
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument()
  })

  it('opens the details from the icon of a server or workplace', async () => {
    const onItemDetails = vi.fn()
    render(<IconCard item={desk} onAction={vi.fn()} onSwitch={vi.fn()} onEdit={vi.fn()} onItemDetails={onItemDetails} />)
    const buttons = screen.getAllByTitle('Details')
    expect(buttons).toHaveLength(2)
    for (const b of buttons) await userEvent.click(b)
    expect(onItemDetails).toHaveBeenCalledTimes(2)
  })
})

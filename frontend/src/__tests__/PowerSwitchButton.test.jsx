import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import PowerSwitchButton from '../components/PowerSwitchButton'
import ZigbeeSwitchList from '../components/ZigbeeSwitchList'

const base = { device: 'Plug1', name: 'NAS plug', serverId: 'nas', serverName: 'NAS', serverOnline: false, state: 'ON', power: 12, available: true }

describe('PowerSwitchButton', () => {
  it('offers the opposite of the current state', async () => {
    render(<PowerSwitchButton gatewayId="zb" sw={base} onSwitch={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: /Plug1: on \(12 W\)/ }))
    expect(screen.getByRole('button', { name: 'Switch off' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Switch on' })).not.toBeInTheDocument()
  })

  it('warns and announces the shutdown when the linked server is online', async () => {
    render(<PowerSwitchButton gatewayId="zb" sw={{ ...base, serverOnline: true }} onSwitch={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: /Plug1/ }))
    expect(screen.getByText(/NAS is online\. It will be shut down over SSH first/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Shut down & switch off' })).toBeInTheDocument()
  })

  it('offers both directions when the state is unknown', async () => {
    render(<PowerSwitchButton gatewayId="zb" sw={{ ...base, state: null }} onSwitch={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: /Plug1/ }))
    expect(screen.getByRole('button', { name: 'Switch on' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Switch off' })).toBeInTheDocument()
  })

  it('calls onSwitch and shows the result', async () => {
    const onSwitch = vi.fn().mockResolvedValue({ output: 'NAS plug switched on' })
    render(<PowerSwitchButton gatewayId="zb" sw={{ ...base, state: 'OFF' }} onSwitch={onSwitch} />)
    await userEvent.click(screen.getByRole('button', { name: /Plug1/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Switch on' }))
    expect(onSwitch).toHaveBeenCalledWith('zb', 'Plug1', 'on')
    await waitFor(() => expect(screen.getByText('NAS plug switched on')).toBeInTheDocument())
  })

  it('shows errors', async () => {
    const onSwitch = vi.fn().mockRejectedValue(new Error('NAS is still online – power left on'))
    render(<PowerSwitchButton gatewayId="zb" sw={base} onSwitch={onSwitch} />)
    await userEvent.click(screen.getByRole('button', { name: /Plug1/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Switch off' }))
    await waitFor(() => expect(screen.getByText(/power left on/)).toBeInTheDocument())
  })

  it('is disabled when the switch is unavailable', () => {
    render(<PowerSwitchButton gatewayId="zb" sw={{ ...base, available: false }} onSwitch={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Plug1: unavailable' })).toBeDisabled()
  })
})

describe('ZigbeeSwitchList', () => {
  it('lists the powered items with their device and power', () => {
    const item = { id: 'zb', zigbee: { connected: true, switches: [{ ...base, name: 'NAS' }, { ...base, device: 'Plug2', name: 'Desk', serverId: 'desk', serverName: 'Desk' }] } }
    render(<ZigbeeSwitchList item={item} onSwitch={vi.fn()} />)
    expect(screen.getByText('NAS')).toBeInTheDocument()
    expect(screen.getByText('Plug1')).toBeInTheDocument()
    expect(screen.getByText('Desk')).toBeInTheDocument()
    expect(screen.getAllByText('12 W')).toHaveLength(2)
    expect(screen.getAllByRole('button')).toHaveLength(2)
  })

  it('shows the state instead of the toggle when read-only', () => {
    const item = { id: 'zb', zigbee: { connected: true, switches: [{ ...base, name: 'NAS' }] } }
    render(<ZigbeeSwitchList item={item} readOnly />)
    expect(screen.getByText('Plug1 · on')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('says when no devices are connected', () => {
    render(<ZigbeeSwitchList item={{ id: 'zb', zigbee: { connected: true, switches: [] } }} readOnly />)
    expect(screen.getByText('No devices connected')).toBeInTheDocument()
  })

  it('shows when the gateway is not connected', () => {
    render(<ZigbeeSwitchList item={{ id: 'zb', zigbee: { connected: false, switches: [] } }} onSwitch={vi.fn()} />)
    expect(screen.getByText('Gateway not connected')).toBeInTheDocument()
  })
})

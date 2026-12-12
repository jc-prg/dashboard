import { render, screen } from '@testing-library/react'
import ServerUsage, { useServerDetails } from '../components/ServerUsage'

afterEach(() => vi.restoreAllMocks())

const item = { id: 'mac', name: 'Mac mini', managementInfo: { type: 'ssh-server', checkInterval: 60, storageWarnings: [{ mount: '/', percent: 90 }], cpuWarning: 80 } }
const details = { distro: 'macOS 14.5', cpuUsage: '5.0%', memUsed: '4096MB', memTotal: '16384MB', storageList: [{ mount: '/', value: '53%|241G|460G' }], fetchedAt: '2026-12-10T08:00:00.000Z' }

function mockDetails(body) {
  global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve(body) }))
}

function Usage() {
  const server = useServerDetails(item, 't')
  return <ServerUsage item={item} details={server} />
}

describe('formatDfSize', () => {
  it('adds a space and a full unit', async () => {
    const { formatDfSize } = await import('../components/ServerUsage')
    expect(['241G', '1.5T', '512M', '20K', '0', '3,2G'].map(formatDfSize)).toEqual(['241 GB', '1.5 TB', '512 MB', '20 kB', '0', '3,2 GB'])
  })
})

describe('ServerUsage', () => {
  it('shows the last known values with a hint while the server is offline', async () => {
    mockDetails({ ...details, offline: true })
    render(<Usage />)
    expect(await screen.findByRole('status')).toHaveTextContent(/offline at the moment – showing the last known values from/)
    expect(screen.getByText('(241 GB of 460 GB)')).toHaveClass('font-normal')
  })

  it('names a failed connection as such', async () => {
    mockDetails({ ...details, stale: true, error: 'connect ETIMEDOUT' })
    render(<Usage />)
    expect(await screen.findByRole('status')).toHaveTextContent(/could not be reached – showing the last known values/)
  })

  it('groups the values and names the warning thresholds, without OS details', async () => {
    mockDetails(details)
    render(<Usage />)
    expect(await screen.findByText('5.0%')).toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'CPU & memory' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Storage' })).toBeInTheDocument()
    expect(screen.getByText('CPU (warn ≥ 80%)')).toBeInTheDocument()
    expect(screen.getByText('(4.0 GB of 16 GB)')).toHaveClass('font-normal')
    expect(screen.queryByText('macOS 14.5')).not.toBeInTheDocument()
  })
})

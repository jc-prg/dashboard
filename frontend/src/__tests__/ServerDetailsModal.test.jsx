import { render, screen } from '@testing-library/react'
import ServerDetailsModal from '../components/ServerDetailsModal'

afterEach(() => vi.restoreAllMocks())

const item = { id: 'mac', name: 'Mac mini', managementInfo: { checkInterval: 60, storageWarnings: [] } }
const details = { distro: 'macOS 14.5', cpuUsage: '5.0%', storageList: [{ mount: '/', value: '53%|241G|460G' }], fetchedAt: '2026-12-10T08:00:00.000Z' }

function mockDetails(body) {
  global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve(body) }))
}

describe('ServerDetailsModal', () => {
  it('shows the last known values with a hint while the server is offline', async () => {
    mockDetails({ ...details, offline: true })
    render(<ServerDetailsModal item={item} token="t" onClose={() => {}} />)
    expect(await screen.findByRole('status')).toHaveTextContent(/offline at the moment – showing the last known values from/)
    expect(screen.getByText('macOS 14.5')).toBeInTheDocument()
    expect(screen.getByText('53% (241G)')).toBeInTheDocument()
  })

  it('names a failed connection as such', async () => {
    mockDetails({ ...details, stale: true, error: 'connect ETIMEDOUT' })
    render(<ServerDetailsModal item={item} token="t" onClose={() => {}} />)
    expect(await screen.findByRole('status')).toHaveTextContent(/could not be reached – showing the last known values/)
  })

  it('shows no hint for fresh values', async () => {
    mockDetails(details)
    render(<ServerDetailsModal item={item} token="t" onClose={() => {}} />)
    expect(await screen.findByText('macOS 14.5')).toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })
})

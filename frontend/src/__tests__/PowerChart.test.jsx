import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import PowerChart, { yScale, segments } from '../components/PowerChart'

const now = Date.now()
const history = (extra = {}) => ({
  available: true, hours: 24, bucketSeconds: 300, start: now - 86400000, end: now, since: now - 86400000,
  points: [
    { t: now - 3 * 3600000, avg: 40, max: 60 },
    { t: now - 3 * 3600000 + 300000, avg: 45, max: 50 },
    // gap of two hours
    { t: now - 3600000, avg: 1200, max: 1500 },
  ],
  stats: { current: 1200, avg: 300.5, max: 1500, kwh: 2.345 },
  ...extra,
})

function mockFetch(body) {
  global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve(body) }))
}

afterEach(() => vi.restoreAllMocks())

describe('PowerChart', () => {
  it('shows stats and the chart', async () => {
    mockFetch(history())
    render(<PowerChart itemId="nas" token="t" />)
    expect(await screen.findByText('2.35 kWh')).toBeInTheDocument()
    expect(screen.getAllByText('1.5 kW').length).toBeGreaterThan(0)
    expect(screen.getByText('301 W')).toBeInTheDocument()
    expect(fetch).toHaveBeenCalledWith('api/items/nas/power-history?hours=24', expect.anything())
    // two line segments (gap) + max lines: 2 areas, 2 avg lines, 2 max lines
    expect(document.querySelectorAll('#item-details-power-chart path')).toHaveLength(6)
    expect(screen.getByText('maximum')).toBeInTheDocument()
  })

  it('loads another range', async () => {
    mockFetch(history())
    render(<PowerChart itemId="nas" token="t" />)
    await screen.findByText('2.35 kWh')
    await userEvent.click(screen.getByRole('button', { name: '7 d' }))
    await waitFor(() => expect(fetch).toHaveBeenLastCalledWith('api/items/nas/power-history?hours=168', expect.anything()))
    expect(screen.getByRole('button', { name: '7 d' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('says when nothing is recorded', async () => {
    mockFetch({ available: false, hours: 24, maxHours: 168 })
    render(<PowerChart itemId="nas" token="t" />)
    expect(await screen.findByText(/No measurements/)).toBeInTheDocument()
  })
})

describe('chart helpers', () => {
  it('rounds the y axis to nice steps', () => {
    expect(yScale(37)).toEqual({ top: 40, ticks: [0, 10, 20, 30, 40] })
    expect(yScale(1500).top).toBe(1500)
    expect(yScale(0).top).toBeGreaterThan(0)
  })

  it('splits segments at missing buckets', () => {
    const p = t => ({ t, avg: 1, max: 1 })
    expect(segments([p(0), p(60), p(400), p(460)], 60).map(s => s.length)).toEqual([2, 2])
  })
})

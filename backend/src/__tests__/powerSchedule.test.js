'use strict'

const { normalizeDays, validateSchedule, cleanSchedule, localNow, createScheduler } = require('../powerSchedule')

describe('schedule shape', () => {
  it('normalizes days', () => {
    expect(normalizeDays('daily')).toHaveLength(7)
    expect(normalizeDays(['Fri', 'mon', 'mon'])).toEqual(['mon', 'fri'])
    expect(normalizeDays([])).toBeNull()
    expect(normalizeDays(['someday'])).toBeNull()
  })

  it('validates entries', () => {
    expect(validateSchedule([{ time: '07:30', days: 'daily', action: 'on' }, { time: '23:59', days: ['sat'], action: 'off' }])).toBeNull()
    expect(validateSchedule([{ time: '7:30', days: 'daily', action: 'on' }])).toMatch(/HH:MM/)
    expect(validateSchedule([{ time: '24:00', days: 'daily', action: 'on' }])).toMatch(/HH:MM/)
    expect(validateSchedule([{ time: '07:30', days: [], action: 'on' }])).toMatch(/days/)
    expect(validateSchedule([{ time: '07:30', days: 'daily', action: 'toggle' }])).toMatch(/on or off/)
    expect(validateSchedule('x')).toMatch(/list/)
  })

  it('writes all seven days as daily', () => {
    expect(cleanSchedule([{ time: '07:30', days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], action: 'on', extra: 1 }]))
      .toEqual([{ time: '07:30', days: 'daily', action: 'on' }])
  })

  it('uses the configured time zone', () => {
    // 2026-12-14 is a Monday; 06:30 UTC = 07:30 in Berlin (CET)
    expect(localNow(new Date('2026-12-14T06:30:10Z'), 'Europe/Berlin')).toEqual({ day: 'mon', date: '2026-12-14', time: '07:30' })
  })
})

describe('scheduler', () => {
  const gw = { id: 'zb', name: 'Zigbee', category: 'zigbee-gateway', zigbee: {} }
  const desk = (schedule) => ({ id: 'desk', name: 'Desk', category: 'workplace', power_switch: { gateway_id: 'zb', device: 'Plug1', schedule } })
  // Monday 2026-12-14 07:30 local time (TZ of the test process)
  const monday0730 = () => {
    const d = new Date(2026, 11, 14, 7, 30, 5)
    return d
  }
  let switchState, zigbee, append, items

  beforeEach(() => {
    switchState = { state: 'OFF', available: true }
    zigbee = {
      powerSwitchInfo: jest.fn(() => ({ gatewayId: 'zb', device: 'Plug1', ...switchState })),
      switchPower: jest.fn(async (_gw, _dev, on) => ({ success: true, output: on ? 'on' : 'off' })),
    }
    append = jest.fn()
  })

  function scheduler() {
    return createScheduler({ loadConfig: () => items, zigbee, append, log: { log() {}, error() {} } })
  }

  it('switches on at the time on matching days, only once per minute', async () => {
    items = [gw, desk([{ time: '07:30', days: ['mon', 'tue'], action: 'on' }])]
    const s = scheduler()
    await Promise.all(s.tick(monday0730()))
    await Promise.all(s.tick(new Date(2026, 11, 14, 7, 30, 40)))
    expect(zigbee.switchPower).toHaveBeenCalledTimes(1)
    expect(zigbee.switchPower).toHaveBeenCalledWith(gw, 'Plug1', true, items)
    expect(append).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'desk', action: 'scheduled power-on', success: true }))
  })

  it('does nothing on other days or times', async () => {
    items = [gw, desk([{ time: '07:30', days: ['tue'], action: 'on' }, { time: '07:31', days: 'daily', action: 'on' }])]
    await Promise.all(scheduler().tick(monday0730()))
    expect(zigbee.switchPower).not.toHaveBeenCalled()
  })

  it('skips when the plug already has the state', async () => {
    switchState.state = 'ON'
    items = [gw, desk([{ time: '07:30', days: 'daily', action: 'on' }])]
    await Promise.all(scheduler().tick(monday0730()))
    expect(zigbee.switchPower).not.toHaveBeenCalled()
    expect(append).not.toHaveBeenCalled()
  })

  it('switches off through switchPower (shutdown of servers first)', async () => {
    switchState.state = 'ON'
    items = [gw, desk([{ time: '07:30', days: 'daily', action: 'off' }])]
    await Promise.all(scheduler().tick(monday0730()))
    expect(zigbee.switchPower).toHaveBeenCalledWith(gw, 'Plug1', false, items)
  })

  it('logs a failure when the switch is unavailable or switching fails', async () => {
    switchState.available = false
    items = [gw, desk([{ time: '07:30', days: 'daily', action: 'on' }])]
    await Promise.all(scheduler().tick(monday0730()))
    expect(zigbee.switchPower).not.toHaveBeenCalled()
    expect(append).toHaveBeenCalledWith(expect.objectContaining({ success: false, error: expect.stringMatching(/unavailable/) }))

    switchState.available = true
    zigbee.switchPower.mockRejectedValue(new Error('"Desk" is still online'))
    await Promise.all(scheduler().tick(monday0730()))
    expect(append).toHaveBeenLastCalledWith(expect.objectContaining({ success: false, error: '"Desk" is still online' }))
  })

  it('survives an invalid config', () => {
    const s = createScheduler({ loadConfig: () => { throw new Error('bad') }, zigbee, append })
    expect(s.tick(monday0730())).toEqual([])
  })
})

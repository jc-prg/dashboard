'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')
const { createPowerHistory } = require('../powerHistory')

const gw = { id: 'zb', name: 'Zigbee', category: 'zigbee-gateway', zigbee: {} }
const nas = (device = 'Plug1') => ({ id: 'nas', name: 'NAS', category: 'server', power_switch: { gateway_id: 'zb', device } })
const desk = { id: 'desk', name: 'Desk', category: 'workplace', power_switch: { gateway_id: 'zb', device: 'Plug2' } }

const T0 = Date.UTC(2026, 11, 14, 12, 0, 0)

function setup({ items = [gw, nas(), desk], infos = {}, file } = {}) {
  let t = T0
  const state = { items, infos }
  const zigbee = {
    powerSwitchInfo: item => (item.power_switch ? { device: item.power_switch.device, ...state.infos[item.id] } : null),
  }
  const h = createPowerHistory({
    loadConfig: () => state.items,
    zigbee,
    file: file || path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ph-')), 'power-history.json'),
    retentionDays: 7,
    sampleIntervalS: 60,
    now: () => t,
    log: { error: jest.fn() },
  })
  const advance = s => { t += s * 1000 }
  return { h, state, advance }
}

describe('power history sampling', () => {
  it('records reported power and skips plugs without measurement or unavailable ones', () => {
    const { h, state, advance } = setup({
      infos: { nas: { available: true, state: 'ON', power: 42.34 }, desk: { available: true, state: 'ON', power: null } },
    })
    h.sample()
    advance(60)
    state.infos.nas = { available: false, state: null, power: null }
    h.sample()
    expect(h.hasHistory('nas')).toBe(true)
    expect(h.hasHistory('desk')).toBe(false)
    const r = h.query('nas', 1)
    expect(r.points).toHaveLength(1)
    expect(r.points[0]).toMatchObject({ avg: 42.3, max: 42.3 })
  })

  it('counts OFF as 0 W only for plugs that reported power before', () => {
    const { h, state, advance } = setup({
      infos: { nas: { available: true, state: 'OFF', power: null }, desk: { available: true, state: 'OFF', power: null } },
    })
    h.sample()
    expect(h.hasHistory('nas')).toBe(false)
    state.infos.nas = { available: true, state: 'ON', power: 10 }
    advance(60); h.sample()
    state.infos.nas = { available: true, state: 'OFF', power: null }
    advance(60); h.sample()
    expect(h.query('nas', 1).stats).toMatchObject({ current: 0, max: 10 })
    expect(h.hasHistory('desk')).toBe(false)
  })

  it('drops samples older than the retention and history of unlinked or re-linked items', () => {
    const { h, state, advance } = setup({ infos: { nas: { available: true, state: 'ON', power: 5 }, desk: { available: true, state: 'ON', power: 3 } } })
    h.sample()
    advance(8 * 86400)
    h.prune(state.items)
    expect(h.hasHistory('nas')).toBe(false)
    h.sample()
    state.items = [gw, nas('Other')]
    h.prune(state.items)
    expect(h.hasHistory('nas')).toBe(false)
    expect(h.hasHistory('desk')).toBe(false)
  })
})

describe('power history query', () => {
  it('buckets to at most 300 points and integrates energy', () => {
    const { h, advance } = setup({ items: [gw, nas()], infos: { nas: { available: true, state: 'ON', power: 100 } } })
    for (let i = 0; i < 7 * 24 * 60; i++) { h.sample(); advance(60) }
    const r = h.query('nas', 168)
    expect(r.available).toBe(true)
    expect(r.points.length).toBeLessThanOrEqual(300)
    expect(r.bucketSeconds).toBe(2040)
    // 100 W for 7 days = 16.8 kWh
    expect(r.stats.kwh).toBeCloseTo(16.8, 1)
    expect(r.stats.avg).toBe(100)
    const day = h.query('nas', 24)
    expect(day.stats.kwh).toBeCloseTo(2.4, 1)
  })

  it('clamps hours and reports missing data', () => {
    const { h } = setup()
    expect(h.query('nas', 9999)).toEqual({ available: false, hours: 168, maxHours: 168 })
    expect(h.query('nas', 'x').hours).toBe(24)
  })

  it('does not count gaps as consumption', () => {
    const { h, state, advance } = setup({ items: [gw, nas()], infos: { nas: { available: true, state: 'ON', power: 60 } } })
    h.sample()
    advance(3600)
    h.sample()
    state.infos.nas.available = false
    // two samples one hour apart: the first counts 2 minutes (not the hour), the last one is "now"
    expect(h.query('nas', 2).stats.kwh).toBe(0.002)
  })
})

describe('power history persistence', () => {
  it('saves atomically and loads again', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ph-')), 'sub', 'power-history.json')
    const a = setup({ file, items: [gw, nas()], infos: { nas: { available: true, state: 'ON', power: 7 } } })
    a.h.sample()
    a.h.save()
    expect(fs.existsSync(`${file}.tmp`)).toBe(false)
    const b = setup({ file, items: [gw, nas()] })
    b.h.load()
    expect(b.h.query('nas', 1).stats.current).toBe(7)
  })

  it('ignores a missing or broken file', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ph-')), 'power-history.json')
    const { h } = setup({ file })
    h.load()
    fs.writeFileSync(file, '{broken')
    h.load()
    expect(h.hasHistory('nas')).toBe(false)
  })
})

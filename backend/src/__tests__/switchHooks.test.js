'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')

process.env.SWITCH_HOOKS_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-')), 'switch-hooks.json')

jest.mock('../config')
jest.mock('../auditLog')
jest.mock('../zigbee', () => ({ powerSwitchInfo: jest.fn(), switchPower: jest.fn() }))

const express = require('express')
const request = require('supertest')
const { loadConfig } = require('../config')
const { append } = require('../auditLog')
const zigbee = require('../zigbee')
const hooks = require('../switchHooks')
const { createHooksRouter } = require('../routes/hooks')

const gw = { id: 'zb', name: 'Zigbee', category: 'zigbee-gateway', zigbee: {} }
const desk = { id: 'desk', name: 'Desk', category: 'workplace', power_switch: { gateway_id: 'zb', device: 'Plug1' } }
const nas = { id: 'nas', name: 'NAS', category: 'server' }

const api = express()
api.use('/api/hooks', createHooksRouter({ waitMs: 50 }))

let info
beforeEach(() => {
  jest.clearAllMocks()
  try { fs.unlinkSync(process.env.SWITCH_HOOKS_FILE) } catch {}
  loadConfig.mockReturnValue([gw, desk, nas])
  info = { gatewayId: 'zb', device: 'Plug1', state: 'OFF', available: true, power: 0 }
  zigbee.powerSwitchInfo.mockImplementation(item => (item.power_switch ? info : null))
  zigbee.switchPower.mockImplementation(async (g, device, on) => {
    info = { ...info, state: on ? 'ON' : 'OFF' }
    return { success: true, output: `switched ${on ? 'on' : 'off'}` }
  })
})

describe('hook keys', () => {
  it('creates, replaces, checks and removes keys', () => {
    expect(hooks.getHook('desk')).toBeNull()
    const a = hooks.createHook('desk')
    expect(a.key).toMatch(/^[\w-]{32}$/)
    expect(hooks.checkKey('desk', a.key)).toBe(true)
    const b = hooks.createHook('desk')
    expect(hooks.checkKey('desk', a.key)).toBe(false)
    expect(hooks.checkKey('desk', b.key)).toBe(true)
    expect(hooks.checkKey('nas', b.key)).toBe(false)
    expect(hooks.checkKey('desk', '')).toBe(false)
    expect(hooks.removeHook('desk')).toBe(true)
    expect(hooks.checkKey('desk', b.key)).toBe(false)
    expect((fs.statSync(process.env.SWITCH_HOOKS_FILE).mode & 0o777).toString(8)).toBe('600')
  })

  it('prunes keys of items without power switch', () => {
    hooks.createHook('desk')
    hooks.createHook('nas')
    hooks.pruneHooks([gw, desk, nas])
    expect(hooks.getHook('desk')).not.toBeNull()
    expect(hooks.getHook('nas')).toBeNull()
  })
})

describe('webhook endpoint', () => {
  it('rejects missing, wrong and foreign keys with the same 401', async () => {
    const { key } = hooks.createHook('desk')
    expect((await request(api).post('/api/hooks/switch/desk/on')).status).toBe(401)
    expect((await request(api).post('/api/hooks/switch/desk/on').set('X-API-Key', 'nope')).status).toBe(401)
    expect((await request(api).post('/api/hooks/switch/nas/on').set('X-API-Key', key)).status).toBe(401)
    expect((await request(api).post('/api/hooks/switch/ghost/on').set('X-API-Key', key)).status).toBe(401)
    // the key is never taken from the URL
    expect((await request(api).post(`/api/hooks/switch/desk/on?key=${key}`)).status).toBe(401)
    expect(zigbee.switchPower).not.toHaveBeenCalled()
  })

  it('switches on and off with X-API-Key or Bearer and writes the audit log', async () => {
    const { key } = hooks.createHook('desk')
    const on = await request(api).post('/api/hooks/switch/desk/on').set('X-API-Key', key)
    expect(on.status).toBe(200)
    expect(on.body).toMatchObject({ id: 'desk', state: 'on', success: true })
    expect(zigbee.switchPower).toHaveBeenCalledWith(gw, 'Plug1', true, expect.any(Array))
    expect(append).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'desk', action: 'power-on (webhook)', success: true }))

    const off = await request(api).post('/api/hooks/switch/desk/off').set('Authorization', `Bearer ${key}`)
    expect(off.body).toMatchObject({ state: 'off', success: true })
  })

  it('does nothing when the switch is already in that state', async () => {
    const { key } = hooks.createHook('desk')
    const res = await request(api).post('/api/hooks/switch/desk/off').set('X-API-Key', key)
    expect(res.status).toBe(200)
    expect(res.body.output).toMatch(/already off/)
    expect(zigbee.switchPower).not.toHaveBeenCalled()
  })

  it('answers 202 while a long shutdown is running and 409 for a second request', async () => {
    const { key } = hooks.createHook('desk')
    info.state = 'ON'
    let finish
    zigbee.switchPower.mockReturnValue(new Promise(r => { finish = r }))
    const first = await request(api).post('/api/hooks/switch/desk/off').set('X-API-Key', key)
    expect(first.status).toBe(202)
    const second = await request(api).post('/api/hooks/switch/desk/off').set('X-API-Key', key)
    expect(second.status).toBe(409)
    finish({ success: true, output: 'done' })
  })

  it('reports errors and unavailable switches', async () => {
    const { key } = hooks.createHook('desk')
    zigbee.switchPower.mockRejectedValue(Object.assign(new Error('Shutdown failed in /etc/x'), { statusCode: 504 }))
    const res = await request(api).post('/api/hooks/switch/desk/on').set('X-API-Key', key)
    expect(res.status).toBe(504)
    expect(res.body.error).toBe('Shutdown failed in [path]')
    info.available = false
    expect((await request(api).post('/api/hooks/switch/desk/on').set('X-API-Key', key)).status).toBe(503)
    expect((await request(api).post('/api/hooks/switch/desk/toggle').set('X-API-Key', key)).status).toBe(400)
  })

  it('returns the state', async () => {
    const { key } = hooks.createHook('desk')
    const res = await request(api).get('/api/hooks/switch/desk').set('X-API-Key', key)
    expect(res.body).toEqual({ id: 'desk', name: 'Desk', state: 'off', available: true, power: 0, busy: false })
  })
})

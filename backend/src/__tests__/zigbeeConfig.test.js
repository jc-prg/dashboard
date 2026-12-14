'use strict'

jest.mock('fs')
const fs = require('fs')
const yaml = require('js-yaml')

const { loadConfig } = require('../config')
const { addItem, updateItem, deleteItem, validate } = require('../configWriter')

function setItems(items) {
  fs.readFileSync.mockReturnValue(yaml.dump({ items }))
}

function getWrittenItems() {
  const calls = fs.writeFileSync.mock.calls
  return calls.length ? yaml.load(calls[calls.length - 1][1]).items : null
}

const sshMgmt = { type: 'ssh-server', host: '10.0.0.5', user: 'u', ssh_key: '/app/config/secrets/k' }
const server = { id: 'nas', name: 'NAS', category: 'server', management: sshMgmt }
const app = { id: 'app', name: 'App', url: 'http://app', management: { type: 'ssh-compose', server_id: 'nas', compose_dir: '/opt/app' } }
const desk = { id: 'desk', name: 'Desk', category: 'workplace' }
const gateway = (extra = {}) => ({ id: 'zb', name: 'Zigbee', category: 'zigbee-gateway', url: 'http://10.0.0.2:8181', zigbee: { ...extra } })
const gatewayBody = (extra = {}) => ({ name: 'Zigbee', category: 'zigbee-gateway', url: 'http://10.0.0.2:8181', zigbee: { ...extra } })
const compose = { type: 'ssh-compose', server_id: 'nas', compose_dir: '/opt/z2m' }
const plug = (device, gateway_id = 'zb') => ({ gateway_id, device })

beforeEach(() => {
  jest.clearAllMocks()
  setItems([])
})

describe('loadConfig with zigbee gateways and power switches', () => {
  it('accepts gateways and items powered by their plugs', () => {
    setItems([{ ...server, power_switch: plug('Plug1') }, { ...desk, power_switch: plug('Plug2') }, gateway()])
    const items = loadConfig()
    expect(items.find(i => i.id === 'zb')).toMatchObject({ zigbee: {}, actions: [] })
    expect(items.find(i => i.id === 'nas').power_switch).toEqual({ ...plug('Plug1'), schedule: [] })
  })

  it('allows ssh management on a gateway', () => {
    setItems([server, { ...gateway(), management: compose }])
    expect(loadConfig().find(i => i.id === 'zb').actions).toEqual(['start', 'stop', 'restart'])
  })

  it('requires the zigbee-gateway category for zigbee settings', () => {
    setItems([{ ...gateway(), category: 'tool' }])
    expect(() => loadConfig()).toThrow(/category zigbee-gateway/)
  })

  it('rejects power switches on other items, to unknown gateways and shared plugs', () => {
    setItems([server, { ...app, power_switch: plug('A') }, gateway()])
    expect(() => loadConfig()).toThrow(/only allowed/)
    setItems([{ ...desk, power_switch: plug('A', 'nope') }])
    expect(() => loadConfig()).toThrow(/not a zigbee-gateway/)
    setItems([gateway(), { ...desk, power_switch: plug('A') }, { ...server, power_switch: plug('A') }])
    expect(() => loadConfig()).toThrow(/more than one item/)
  })

  it.each([
    ['management.type zigbee-gateway', { management: { type: 'zigbee-gateway', token_file: '/app/config/secrets/t', switches: [{ device: 'A', name: 'x', server_id: 'desk' }, { device: 'B' }] } }],
    ['zigbee.switches', { zigbee: { token_file: '/app/config/secrets/t', switches: [{ device: 'A', name: 'x', server_id: 'desk' }, { device: 'B' }] } }],
  ])('reads the old %s shape', (_, legacy) => {
    setItems([desk, { id: 'zb', name: 'Z', category: 'zigbee-gateway', url: 'http://z', ...legacy }])
    const items = loadConfig()
    expect(items.find(i => i.id === 'zb')).toMatchObject({ management: null, zigbee: { token_file: '/app/config/secrets/t' } })
    expect(items.find(i => i.id === 'desk').power_switch).toEqual({ ...plug('A'), schedule: [] })
  })
})

describe('validate', () => {
  it('accepts a gateway with ssh-compose management and rejects the old management type', () => {
    expect(validate({ ...gatewayBody(), management: compose })).toBeNull()
    expect(validate({ ...gatewayBody(), management: { type: 'zigbee-gateway' } })).toHaveProperty(['management.type'])
    expect(validate(gatewayBody({ token_file: '/etc/passwd' }))).toHaveProperty(['zigbee.token_file'])
  })

  it('accepts power switches on ssh-servers and workplaces only', () => {
    expect(validate({ name: 'Desk', category: 'workplace', power_switch: plug('Steckdose 4') })).toBeNull()
    expect(validate({ name: 'NAS', category: 'server', management: sshMgmt, power_switch: plug('A') })).toBeNull()
    expect(validate({ name: 'T', category: 'tool', url: 'http://t', power_switch: plug('A') })).toHaveProperty('power_switch')
    expect(validate({ name: 'Box', category: 'server', power_switch: plug('A') })).toBeNull()
  })

  it.each(['bad/name', 'bridge', 'bridge request', '', 'x'.repeat(65)])('rejects device name %j', device => {
    expect(validate({ name: 'Desk', category: 'workplace', power_switch: plug(device) })).toHaveProperty('power_switch')
  })

  it('rejects a missing gateway id', () => {
    expect(validate({ name: 'Desk', category: 'workplace', power_switch: { device: 'A' } })).toHaveProperty('power_switch')
  })
})

describe('addItem / updateItem / deleteItem', () => {
  it('writes a clean gateway item next to its ssh management', () => {
    setItems([server])
    addItem({ ...gatewayBody({ token_file: '/app/config/secrets/z2m', switches: [{ device: 'x' }] }), management: compose })
    const zb = getWrittenItems().find(i => i.category === 'zigbee-gateway')
    expect(zb.zigbee).toEqual({ token_file: '/app/config/secrets/z2m' })
    expect(zb.management).toEqual(compose)
  })

  it('drops zigbee settings of other categories', () => {
    addItem({ name: 'T', category: 'tool', url: 'http://t', zigbee: { token_file: '/app/config/secrets/x' } })
    expect(getWrittenItems()[0]).not.toHaveProperty('zigbee')
  })

  it('writes a schedule with the power switch and rejects invalid ones', () => {
    setItems([gateway()])
    addItem({ name: 'Desk', category: 'workplace', power_switch: { ...plug('A'), schedule: [
      { time: '07:30', days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], action: 'on' },
      { time: '18:00', days: ['fri', 'mon'], action: 'off' },
    ] } })
    expect(getWrittenItems().find(i => i.id === 'desk').power_switch.schedule).toEqual([
      { time: '07:30', days: 'daily', action: 'on' },
      { time: '18:00', days: ['mon', 'fri'], action: 'off' },
    ])
    expect(validate({ name: 'Desk', category: 'workplace', power_switch: { ...plug('A'), schedule: [{ time: '25:00', days: 'daily', action: 'on' }] } }))
      .toHaveProperty('power_switch')
    setItems([gateway(), { ...desk, power_switch: { ...plug('A'), schedule: [{ time: 'x', days: 'daily', action: 'on' }] } }])
    expect(() => loadConfig()).toThrow(/HH:MM/)
  })

  it('writes the power switch of an item', () => {
    setItems([gateway()])
    addItem({ name: 'Desk', category: 'workplace', power_switch: { gateway_id: 'zb', device: ' Plug1 ' } })
    expect(getWrittenItems().find(i => i.id === 'desk').power_switch).toEqual(plug('Plug1'))
  })

  it('writes the shutdown lead time of an ssh-server (not the default, not for workplaces)', () => {
    setItems([gateway()])
    addItem({ name: 'NAS', category: 'server', management: sshMgmt, power_switch: { ...plug('A'), shutdown_warning: 3 } })
    expect(getWrittenItems().find(i => i.id === 'nas').power_switch).toEqual({ ...plug('A'), shutdown_warning: 3 })
    setItems([gateway()])
    addItem({ name: 'NAS', category: 'server', management: sshMgmt, power_switch: { ...plug('A'), shutdown_warning: 1 } })
    expect(getWrittenItems().find(i => i.id === 'nas').power_switch).toEqual(plug('A'))
    setItems([gateway()])
    addItem({ name: 'Desk', category: 'workplace', power_switch: { ...plug('B'), shutdown_warning: 2 } })
    expect(getWrittenItems().find(i => i.id === 'desk').power_switch).toEqual(plug('B'))
  })

  it('accepts a lead time of 1–5 minutes only', () => {
    const body = w => ({ name: 'NAS', category: 'server', management: sshMgmt, power_switch: { ...plug('A'), shutdown_warning: w } })
    expect(validate(body(5))).toBeNull()
    expect(validate(body(0))).toHaveProperty('power_switch')
    expect(validate(body(6))).toHaveProperty('power_switch')
    expect(validate(body('2'))).toHaveProperty('power_switch')
    setItems([gateway(), { ...server, power_switch: { ...plug('A'), shutdown_warning: 10 } }])
    expect(() => loadConfig()).toThrow(/shutdown_warning/)
    setItems([gateway(), { ...server, power_switch: { ...plug('A'), shutdown_warning: 2 } }])
    expect(loadConfig().find(i => i.id === 'nas').power_switch.shutdown_warning).toBe(2)
  })

  it('rejects an unknown gateway and a plug that already powers another item', () => {
    setItems([desk])
    expect(() => addItem({ name: 'Lamp', category: 'workplace', power_switch: plug('A') })).toThrow(/not found/)
    setItems([gateway(), { ...desk, power_switch: plug('A') }])
    expect(() => addItem({ name: 'Lamp', category: 'workplace', power_switch: plug('A') })).toThrow(/already powers/)
  })

  it('keeps the own plug on update and removes it when the switch is deleted', () => {
    setItems([gateway(), { ...desk, power_switch: plug('A') }])
    updateItem('desk', { name: 'Desk', category: 'workplace', power_switch: plug('A') })
    expect(getWrittenItems().find(i => i.id === 'desk').power_switch).toEqual(plug('A'))
    updateItem('desk', { name: 'Desk', category: 'workplace' })
    expect(getWrittenItems().find(i => i.id === 'desk')).not.toHaveProperty('power_switch')
  })

  it('unlinks the powered items when their gateway is deleted or no gateway any more', () => {
    setItems([gateway(), { ...desk, power_switch: plug('A') }])
    deleteItem('zb')
    expect(getWrittenItems().find(i => i.id === 'desk')).not.toHaveProperty('power_switch')
    setItems([gateway(), { ...desk, power_switch: plug('A') }])
    updateItem('zb', { name: 'Z', category: 'tool', url: 'http://z' })
    expect(getWrittenItems().find(i => i.id === 'desk')).not.toHaveProperty('power_switch')
  })

  it('migrates the old shape on the next write', () => {
    setItems([desk, { id: 'zb', name: 'Z', category: 'zigbee-gateway', url: 'http://z', zigbee: { switches: [{ device: 'A', server_id: 'desk' }, { device: 'B' }] } }])
    updateItem('desk', { name: 'Desk', category: 'workplace', power_switch: plug('A') })
    expect(getWrittenItems()).toEqual([
      { id: 'desk', name: 'Desk', category: 'workplace', power_switch: plug('A') },
      { id: 'zb', name: 'Z', category: 'zigbee-gateway', url: 'http://z', zigbee: {} },
    ])
  })
})

describe('workplace items', () => {
  it('need no url, drop url/health check and may not have management', () => {
    setItems([{ ...desk, url: 'http://x', health_check: 'http://x/h' }])
    expect(loadConfig()[0]).toMatchObject({ url: null, health_check: null, actions: [] })
    setItems([{ ...desk, management: sshMgmt }])
    expect(() => loadConfig()).toThrow(/no management/)
  })

  it('are written with the main fields only', () => {
    addItem({ name: 'Desk', category: 'workplace', url: 'http://x', health_check: 'http://h', security_sources: ['x'], description: 'Light' })
    expect(getWrittenItems()[0]).toEqual({ id: 'desk', name: 'Desk', category: 'workplace', description: 'Light' })
  })
})

describe('url', () => {
  it('is optional for servers, required for other categories', () => {
    expect(validate({ name: 'Box', category: 'server' })).toBeNull()
    expect(validate({ name: 'App', category: 'project' })).toHaveProperty('url')
    setItems([{ id: 'box', name: 'Box', category: 'server' }])
    expect(loadConfig()[0].url).toBeNull()
  })
})

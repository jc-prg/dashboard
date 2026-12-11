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

const server = { id: 'nas', name: 'NAS', category: 'server', management: { type: 'ssh-server', host: '10.0.0.5', user: 'u', ssh_key: '/app/config/secrets/k' } }
const app = { id: 'app', name: 'App', url: 'http://app', management: { type: 'ssh-compose', server_id: 'nas', compose_dir: '/opt/app' } }
const gateway = (switches, extra = {}) => ({
  id: 'zb', name: 'Zigbee', category: 'zigbee-gateway', url: 'http://10.0.0.2:8181',
  management: { type: 'zigbee-gateway', switches, ...extra },
})
const gatewayBody = (switches, extra = {}) => ({
  name: 'Zigbee', category: 'zigbee-gateway', url: 'http://10.0.0.2:8181',
  management: { type: 'zigbee-gateway', switches, ...extra },
})

beforeEach(() => {
  jest.clearAllMocks()
  setItems([])
})

describe('loadConfig with zigbee gateways', () => {
  it('accepts a gateway with switches and no generic actions', () => {
    setItems([server, gateway([{ device: 'Plug1', server_id: 'nas' }, { device: 'Plug2' }])])
    const zb = loadConfig().find(i => i.id === 'zb')
    expect(zb.category).toBe('zigbee-gateway')
    expect(zb.actions).toEqual([])
  })

  it('requires the zigbee-gateway category', () => {
    setItems([{ ...gateway([]), category: 'tool' }])
    expect(() => loadConfig()).toThrow(/category zigbee-gateway/)
  })

  it('rejects duplicate devices and switches without device', () => {
    setItems([gateway([{ device: 'A' }, { device: 'A' }])])
    expect(() => loadConfig()).toThrow(/twice/)
    setItems([gateway([{ name: 'x' }])])
    expect(() => loadConfig()).toThrow(/without device/)
  })

  it('rejects links to unknown or non ssh-server items', () => {
    setItems([gateway([{ device: 'A', server_id: 'nope' }])])
    expect(() => loadConfig()).toThrow(/not an ssh-server/)
    setItems([server, app, gateway([{ device: 'A', server_id: 'app' }])])
    expect(() => loadConfig()).toThrow(/not an ssh-server/)
  })

  it('rejects a server powered by two switches', () => {
    setItems([server, gateway([{ device: 'A', server_id: 'nas' }, { device: 'B', server_id: 'nas' }])])
    expect(() => loadConfig()).toThrow(/more than one switch/)
  })
})

describe('validate zigbee-gateway', () => {
  it('accepts a valid gateway', () => {
    expect(validate(gatewayBody([{ device: 'Steckdose 4', name: 'NAS', server_id: 'nas' }]))).toBeNull()
  })

  it('requires category and management type together', () => {
    expect(validate({ ...gatewayBody([]), category: 'tool' })).toHaveProperty(['management.type'])
    expect(validate({ name: 'x', url: 'http://x', category: 'zigbee-gateway' })).toHaveProperty(['management.type'])
  })

  it.each(['bad/name', 'bridge', 'bridge request', '', 'x'.repeat(65)])('rejects device name %j', device => {
    expect(validate(gatewayBody([{ device }]))).toHaveProperty(['management.switches'])
  })

  it('rejects duplicate devices, duplicate server links and token files outside secrets', () => {
    expect(validate(gatewayBody([{ device: 'A' }, { device: 'A' }]))).toHaveProperty(['management.switches'])
    expect(validate(gatewayBody([{ device: 'A', server_id: 's' }, { device: 'B', server_id: 's' }]))).toHaveProperty(['management.switches'])
    expect(validate(gatewayBody([], { token_file: '/etc/passwd' }))).toHaveProperty(['management.token_file'])
  })
})

describe('addItem / updateItem / deleteItem with zigbee gateways', () => {
  it('writes a clean gateway item', () => {
    setItems([server])
    addItem(gatewayBody([{ device: ' Plug1 ', name: ' ', server_id: 'nas' }], { token_file: '/app/config/secrets/z2m', extra: 1 }))
    const zb = getWrittenItems().find(i => i.category === 'zigbee-gateway')
    expect(zb.management).toEqual({ type: 'zigbee-gateway', token_file: '/app/config/secrets/z2m', switches: [{ device: 'Plug1', server_id: 'nas' }] })
  })

  it('rejects a link to a missing server', () => {
    setItems([])
    expect(() => addItem(gatewayBody([{ device: 'A', server_id: 'nas' }]))).toThrow(/not found/)
  })

  it('rejects a server already powered by another gateway', () => {
    setItems([server, gateway([{ device: 'A', server_id: 'nas' }])])
    expect(() => addItem({ ...gatewayBody([{ device: 'B', server_id: 'nas' }]), name: 'Other' })).toThrow(/already linked/)
  })

  it('allows keeping the own link on update', () => {
    setItems([server, gateway([{ device: 'A', server_id: 'nas' }])])
    expect(() => updateItem('zb', gatewayBody([{ device: 'A', server_id: 'nas' }]))).not.toThrow()
  })

  it('unlinks switches when their server is deleted', () => {
    setItems([server, gateway([{ device: 'A', name: 'NAS', server_id: 'nas' }, { device: 'B' }])])
    deleteItem('nas')
    const zb = getWrittenItems().find(i => i.id === 'zb')
    expect(zb.management.switches).toEqual([{ device: 'A', name: 'NAS' }, { device: 'B' }])
  })

  it('unlinks switches when the server stops being an ssh-server', () => {
    setItems([server, gateway([{ device: 'A', server_id: 'nas' }])])
    updateItem('nas', { name: 'NAS', category: 'server', url: 'http://nas' })
    expect(getWrittenItems().find(i => i.id === 'zb').management.switches).toEqual([{ device: 'A' }])
  })
})

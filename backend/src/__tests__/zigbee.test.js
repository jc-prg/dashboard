'use strict'

jest.mock('../config')
jest.mock('../healthcheck', () => ({ isSafeUrl: () => true, tcpPing: jest.fn(), getStatus: () => ({ status: 'online' }) }))
jest.mock('../ssh', () => ({ runSshCommand: jest.fn() }))
jest.mock('../localExec', () => ({ isLocalHost: jest.fn(() => false) }))

const { WebSocketServer } = require('ws')
const { tcpPing } = require('../healthcheck')
const { runSshCommand } = require('../ssh')
const { isLocalHost } = require('../localExec')
const zigbee = require('../zigbee')

const DEVICES = [
  { friendly_name: 'Coordinator', type: 'Coordinator' },
  { friendly_name: 'Plug1', type: 'Router', definition: { exposes: [{ type: 'switch', features: [{ name: 'state', property: 'state' }] }, { type: 'numeric', name: 'power' }] } },
  { friendly_name: 'Plug2', type: 'Router', definition: { exposes: [{ type: 'switch', features: [] }] } },
  { friendly_name: 'Sensor1', type: 'EndDevice', definition: { exposes: [{ type: 'numeric', name: 'temperature' }] } },
]

let wss, port, sent, echo, state
const server = { id: 'nas', name: 'NAS', power_switch: { gateway_id: 'zb', device: 'Plug1' }, management: { type: 'ssh-server', host: '10.0.0.5', port: 22, user: 'u', ssh_key: '/k', os: 'linux' } }
let gw

function waitFor(cond, ms = 2000) {
  return new Promise((resolve, reject) => {
    const start = Date.now()
    const tick = () => {
      if (cond()) return resolve()
      if (Date.now() - start > ms) return reject(new Error('timeout waiting'))
      setTimeout(tick, 10)
    }
    tick()
  })
}

beforeAll(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'error').mockImplementation(() => {})
  wss = new WebSocketServer({ port: 0 })
  await new Promise(r => wss.on('listening', r))
  port = wss.address().port
  wss.on('connection', ws => {
    ws.send(JSON.stringify({ topic: 'bridge/info', payload: { version: '2.6.3' } }))
    ws.send(JSON.stringify({ topic: 'bridge/devices', payload: DEVICES }))
    for (const [name, s] of Object.entries(state)) ws.send(JSON.stringify({ topic: name, payload: { state: s, power: 12.5 } }))
    ws.on('message', data => {
      const msg = JSON.parse(data)
      sent.push(msg)
      const name = msg.topic.replace(/\/set$/, '')
      if (echo && state[name] !== msg.payload.state) {
        state[name] = msg.payload.state
        ws.send(JSON.stringify({ topic: name, payload: { state: msg.payload.state, power: 0 } }))
      }
    })
  })
})

afterAll(async () => {
  zigbee.stopAll()
  for (const c of wss.clients) c.terminate()
  await new Promise(r => wss.close(r))
})

beforeEach(async () => {
  zigbee.stopAll()
  sent = []
  echo = true
  state = { Plug1: 'ON', Plug2: 'OFF' }
  tcpPing.mockReset()
  runSshCommand.mockReset()
  isLocalHost.mockReturnValue(false)
  gw = {
    id: 'zb', name: 'Zigbee', category: 'zigbee-gateway', url: `http://localhost:${port}/`,
    zigbee: {},
  }
  zigbee.syncGateways([gw, server])
  await waitFor(() => zigbee.gatewayInfo(gw, [gw, server]).switches[0].state === 'ON')
})

describe('wsUrl', () => {
  it('maps http(s) to ws(s) and appends /api', () => {
    expect(zigbee.wsUrl({ url: 'http://10.0.0.2:8181/', management: {} })).toBe('ws://10.0.0.2:8181/api')
    expect(zigbee.wsUrl({ url: 'https://z.example/z2m', management: {} })).toBe('wss://z.example/z2m/api')
  })
})

describe('state cache', () => {
  it('reports switch states, power and server links', () => {
    const info = zigbee.gatewayInfo(gw, [gw, server])
    expect(info.connected).toBe(true)
    expect(info.switches).toHaveLength(1)
    expect(info.switches[0]).toEqual({ device: 'Plug1', name: 'NAS', serverId: 'nas', serverName: 'NAS', serverOnline: true, state: 'ON', power: 12.5, available: true })
    expect(zigbee.powerSwitchInfo(server, [gw, server])).toMatchObject({ gatewayId: 'zb', device: 'Plug1', state: 'ON' })
    expect(zigbee.powerSwitchInfo(gw, [gw, server])).toBeNull()
  })

  it('lists only switch-capable devices', () => {
    expect(zigbee.getDevices('zb').devices.map(d => d.name)).toEqual(['Plug1', 'Plug2'])
  })

  it('disconnects removed gateways', () => {
    zigbee.syncGateways([server])
    expect(zigbee.gatewayInfo(gw, [gw]).connected).toBe(false)
  })
})

describe('setSwitch', () => {
  const lamp = { id: 'lamp', name: 'Lamp', category: 'workplace', power_switch: { gateway_id: 'zb', device: 'Plug2' } }
  const all = () => [gw, server, lamp]

  it('sends <device>/set and resolves on the state echo', async () => {
    await zigbee.setSwitch(gw, 'Plug2', 'ON', all())
    expect(sent).toEqual([{ topic: 'Plug2/set', payload: { state: 'ON' } }])
    expect(zigbee.gatewayInfo(gw, all()).switches.find(s => s.device === 'Plug2').state).toBe('ON')
  })

  it('resolves right away when the device already has the state', async () => {
    echo = false
    await expect(zigbee.setSwitch(gw, 'Plug1', 'ON', all(), 200)).resolves.toEqual({ state: 'ON' })
  })

  it('times out without an echo', async () => {
    echo = false
    await expect(zigbee.setSwitch(gw, 'Plug2', 'ON', all(), 100)).rejects.toThrow(/No response/)
  })

  it('refuses devices that do not power an item', async () => {
    await expect(zigbee.setSwitch(gw, 'Plug2', 'ON', [gw, server])).rejects.toMatchObject({ statusCode: 404 })
    expect(sent).toEqual([])
  })

  it('lists only the plugs that power items, sorted by item name', () => {
    expect(zigbee.gatewayInfo(gw, all()).switches.map(s => [s.device, s.name])).toEqual([['Plug2', 'Lamp'], ['Plug1', 'NAS']])
  })
})

describe('switchPower', () => {
  const fast = { pollMs: 1, shutdownTimeoutMs: 200, offDelayMs: 0 }
  const all = () => [gw, server]

  it('switches on without touching the server', async () => {
    state.Plug1 = 'OFF'
    zigbee.syncGateways([])
    zigbee.syncGateways(all())
    await waitFor(() => zigbee.gatewayInfo(gw, all()).switches[0].state === 'OFF')
    await expect(zigbee.switchPower(gw, 'Plug1', true, all(), fast)).resolves.toMatchObject({ success: true })
    expect(runSshCommand).not.toHaveBeenCalled()
  })

  it('switches off directly when the linked server is offline', async () => {
    tcpPing.mockResolvedValue({ status: 'offline' })
    await zigbee.switchPower(gw, 'Plug1', false, all(), fast)
    expect(runSshCommand).not.toHaveBeenCalled()
    expect(sent).toEqual([{ topic: 'Plug1/set', payload: { state: 'OFF' } }])
  })

  it('shuts an online server down first and cuts power once it is offline', async () => {
    tcpPing
      .mockResolvedValueOnce({ status: 'online' })   // before shutdown
      .mockResolvedValueOnce({ status: 'online' })   // still going down
      .mockResolvedValue({ status: 'offline' })
    runSshCommand.mockResolvedValue({ code: null, stdout: 'users: jean \ngui: dialog shown (jean, wayland)\nconsole: announced\nresult: shutdown', stderr: '' })
    const result = await zigbee.switchPower(gw, 'Plug1', false, all(), fast)
    // Linux: announced shutdown script over stdin, default lead time 1 minute
    expect(runSshCommand).toHaveBeenCalledWith(expect.objectContaining({
      host: '10.0.0.5', command: 'sh -s -- 60', stdin: expect.stringContaining('dashboard-shutdown.cancel'),
    }))
    expect(runSshCommand.mock.calls[0][0].commandTimeoutMs).toBeGreaterThan(60000)
    expect(result.output).toMatch(/NAS shut down \(announced: desktop: dialog shown \(jean, wayland\); terminals: announced\)/)
    expect(sent).toEqual([{ topic: 'Plug1/set', payload: { state: 'OFF' } }])
  })

  it('uses the configured lead time of the power switch', async () => {
    tcpPing.mockResolvedValueOnce({ status: 'online' }).mockResolvedValue({ status: 'offline' })
    runSshCommand.mockResolvedValue({ code: null, stdout: '', stderr: '' })
    const slow = { ...server, power_switch: { ...server.power_switch, shutdown_warning: 3 } }
    await zigbee.switchPower(gw, 'Plug1', false, [gw, slow], fast)
    expect(runSshCommand).toHaveBeenCalledWith(expect.objectContaining({ command: 'sh -s -- 180' }))
  })

  it('keeps the power on when a logged-in user cancels the shutdown', async () => {
    tcpPing.mockResolvedValue({ status: 'online' })
    runSshCommand.mockResolvedValue({ code: 3, stdout: 'gui: dialog shown (jean, x11)\nconsole: announced\nresult: cancelled (desktop)', stderr: '' })
    await expect(zigbee.switchPower(gw, 'Plug1', false, all(), fast))
      .rejects.toMatchObject({ statusCode: 409, message: expect.stringMatching(/cancelled \(desktop\).*power left on/) })
    expect(sent).toEqual([])
  })

  it('reports a shutdown without logged-in users', async () => {
    tcpPing.mockResolvedValueOnce({ status: 'online' }).mockResolvedValue({ status: 'offline' })
    runSshCommand.mockResolvedValue({ code: 0, stdout: 'users: none\nresult: shutdown', stderr: '' })
    const result = await zigbee.switchPower(gw, 'Plug1', false, all(), fast)
    expect(result.output).toMatch(/NAS shut down \(announced: nobody logged in\)/)
  })

  it('shuts windows servers down without announcement', async () => {
    tcpPing.mockResolvedValueOnce({ status: 'online' }).mockResolvedValue({ status: 'offline' })
    runSshCommand.mockResolvedValue({ code: null, stdout: '', stderr: '' })
    const win = { ...server, management: { ...server.management, os: 'windows' } }
    await zigbee.switchPower(gw, 'Plug1', false, [gw, win], fast)
    expect(runSshCommand).toHaveBeenCalledWith(expect.objectContaining({ command: 'shutdown /s /t 0' }))
    expect(runSshCommand.mock.calls[0][0].stdin).toBeUndefined()
  })

  it('tolerates a dropped SSH connection while the server goes down', async () => {
    tcpPing.mockResolvedValueOnce({ status: 'online' }).mockResolvedValue({ status: 'offline' })
    runSshCommand.mockRejectedValue(new Error('read ECONNRESET'))
    await expect(zigbee.switchPower(gw, 'Plug1', false, all(), fast)).resolves.toMatchObject({ success: true })
  })

  it('keeps the power on when the shutdown command fails', async () => {
    tcpPing.mockResolvedValue({ status: 'online' })
    runSshCommand.mockResolvedValue({ code: 1, stdout: '', stderr: 'sudo: a password is required' })
    await expect(zigbee.switchPower(gw, 'Plug1', false, all(), fast)).rejects.toThrow(/password is required.*power left on/)
    expect(sent).toEqual([])
  })

  it('keeps the power on when the server stays online', async () => {
    tcpPing.mockResolvedValue({ status: 'online' })
    runSshCommand.mockResolvedValue({ code: 0, stdout: '', stderr: '' })
    await expect(zigbee.switchPower(gw, 'Plug1', false, all(), fast)).rejects.toThrow(/still online.*power left on/)
    expect(sent).toEqual([])
  })

  it('refuses to switch off the server running the dashboard', async () => {
    isLocalHost.mockReturnValue(true)
    await expect(zigbee.switchPower(gw, 'Plug1', false, all(), fast)).rejects.toMatchObject({ statusCode: 400 })
    expect(sent).toEqual([])
  })

  it('switches a workplace off without SSH and reports it as not online', async () => {
    const desk = { id: 'desk', name: 'Desk', category: 'workplace', power_switch: { gateway_id: 'zb', device: 'Plug1' } }
    expect(zigbee.powerSwitchInfo(desk, [gw, desk])).toMatchObject({ gatewayId: 'zb', serverName: 'Desk', serverOnline: false })
    await expect(zigbee.switchPower(gw, 'Plug1', false, [gw, desk], fast)).resolves.toMatchObject({ output: 'Desk (Plug1) switched off' })
    expect(tcpPing).not.toHaveBeenCalled()
    expect(runSshCommand).not.toHaveBeenCalled()
  })

  it('uses the windows shutdown command for windows servers', () => {
    expect(zigbee.shutdownCommand('windows')).toBe('shutdown /s /t 0')
  })
})

describe('testSwitch', () => {
  const { getStatus } = require('../healthcheck')

  it('switches a known device that powers no item', async () => {
    await zigbee.testSwitch(gw, 'Plug2', 'ON', [gw, server])
    await expect(zigbee.testSwitch(gw, 'Plug2', 'OFF', [gw, server])).resolves.toEqual({ state: 'OFF' })
    expect(sent.map(m => m.topic)).toEqual(['Plug2/set', 'Plug2/set'])
  })

  it('refuses unknown or non-switch devices', async () => {
    await expect(zigbee.testSwitch(gw, 'Sensor1', 'ON', [gw])).rejects.toMatchObject({ statusCode: 404 })
    await expect(zigbee.testSwitch(gw, 'Nope', 'ON', [gw])).rejects.toMatchObject({ statusCode: 404 })
  })

  it('refuses to cut the power of a linked server that is online', async () => {
    await expect(zigbee.testSwitch(gw, 'Plug1', 'OFF', [gw, server])).rejects.toMatchObject({ statusCode: 409 })
    expect(sent).toEqual([])
    expect(getStatus('nas').status).toBe('online')
  })

  it('switches off the plug of a workplace', async () => {
    const desk = { id: 'desk', name: 'Desk', category: 'workplace', power_switch: { gateway_id: 'zb', device: 'Plug1' } }
    await expect(zigbee.testSwitch(gw, 'Plug1', 'OFF', [gw, desk])).resolves.toEqual({ state: 'OFF' })
  })
})

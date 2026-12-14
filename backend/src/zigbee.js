'use strict'

// Zigbee2MQTT gateways (items with category "zigbee-gateway"; settings in item.zigbee).
// One persistent WebSocket per gateway to the Zigbee2MQTT frontend API (<url>/api). On connect the
// gateway sends bridge/devices and the last state of every device; afterwards each change. The
// cache below is fed from that, so item responses show live switch states without extra requests.
// Switching: send { topic: "<device>/set", payload: { state: "ON" | "OFF" } } and wait for the state echo.

const fs = require('fs')
const WebSocket = require('ws')
const { loadConfig } = require('./config')
const { isSafeUrl, tcpPing, getStatus } = require('./healthcheck')
const { runSshCommand } = require('./ssh')
const { isLocalHost } = require('./localExec')
const {
  supportsAnnouncement, warningMinutes, runAnnouncement, describeStatus, cancelledBy, EXIT_CANCELLED,
} = require('./shutdownAnnounce')

const SWITCH_TIMEOUT_MS = parseInt(process.env.ZIGBEE_TIMEOUT_MS || '10000', 10)
const SHUTDOWN_TIMEOUT_MS = parseInt(process.env.ZIGBEE_SHUTDOWN_TIMEOUT_MS || '180000', 10)
const POWER_OFF_DELAY_MS = parseInt(process.env.ZIGBEE_POWER_OFF_DELAY_S || '15', 10) * 1000
const SHUTDOWN_POLL_MS = 5000
const RECONNECT_MIN_MS = 2000
const RECONNECT_MAX_MS = 60000
const HEARTBEAT_MS = 30000

// gatewayId -> { key, url, ws, connected, devices: Map<name, device>, waiters: Set, closed, backoff, timers }
const gateways = new Map()

function httpError(message, statusCode) {
  const err = new Error(message)
  err.statusCode = statusCode
  return err
}

function isGateway(item) {
  return item?.category === 'zigbee-gateway' && !!item.zigbee
}

function readToken(zigbee) {
  if (!zigbee?.token_file) return null
  try {
    return fs.readFileSync(zigbee.token_file, 'utf8').trim() || null
  } catch (err) {
    console.error(`[zigbee] Cannot read token file: ${err.code || err.message}`)
    return null
  }
}

// http://host:8181/ -> ws://host:8181/api (wss for https), token as ?token=
function wsUrl(item) {
  const u = new URL(item.url)
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:'
  u.pathname = `${u.pathname.replace(/\/+$/, '')}/api`
  u.search = ''
  u.hash = ''
  const token = readToken(item.zigbee)
  if (token) u.searchParams.set('token', token)
  return u.toString()
}

// A device is a switch if it exposes a "switch" (or a top-level binary "state")
function isSwitchDevice(dev) {
  const exposes = dev?.definition?.exposes || []
  return exposes.some(e => e.type === 'switch' || (e.property === 'state' && e.type === 'binary'))
}

function handleMessage(gw, raw) {
  let msg
  try { msg = JSON.parse(raw) } catch { return }
  const topic = msg?.topic
  if (typeof topic !== 'string') return

  if (topic === 'bridge/devices' && Array.isArray(msg.payload)) {
    const next = new Map()
    for (const d of msg.payload) {
      if (!d?.friendly_name || d.type === 'Coordinator') continue
      const prev = gw.devices.get(d.friendly_name) || {}
      next.set(d.friendly_name, { ...prev, name: d.friendly_name, isSwitch: isSwitchDevice(d) })
    }
    gw.devices = next
    return
  }
  if (topic.startsWith('bridge/')) return

  const availability = topic.endsWith('/availability')
  const name = availability ? topic.slice(0, -'/availability'.length) : topic
  if (name.includes('/')) return
  const dev = gw.devices.get(name) || { name, isSwitch: false }
  if (availability) {
    const state = typeof msg.payload === 'string' ? msg.payload : msg.payload?.state
    if (state) dev.availability = state
  } else if (msg.payload && typeof msg.payload === 'object') {
    const p = msg.payload
    if (p.state === 'ON' || p.state === 'OFF') dev.state = p.state
    if (typeof p.power === 'number') dev.power = p.power
    if (typeof p.linkquality === 'number') dev.linkquality = p.linkquality
    dev.updatedAt = new Date().toISOString()
  }
  gw.devices.set(name, dev)
  for (const w of gw.waiters) w(name, dev)
}

function connect(gw) {
  if (gw.closed) return
  const ws = new WebSocket(gw.url, { handshakeTimeout: 10000 })
  gw.ws = ws
  let alive = true

  ws.on('open', () => {
    if (!gw.connected) console.log(`[zigbee] Connected to gateway "${gw.id}"`)
    gw.connected = true
    gw.lastError = null
    gw.backoff = RECONNECT_MIN_MS
    gw.heartbeat = setInterval(() => {
      if (!alive) return ws.terminate()
      alive = false
      try { ws.ping() } catch {}
    }, HEARTBEAT_MS)
    gw.heartbeat.unref?.()
  })
  ws.on('pong', () => { alive = true })
  ws.on('message', data => { alive = true; handleMessage(gw, data.toString()) })
  ws.on('error', err => {
    // Log only when the error changes, the gateway may stay unreachable for hours
    if (gw.lastError !== err.message) console.error(`[zigbee] Gateway "${gw.id}": ${err.message}`)
    gw.lastError = err.message
  })
  ws.on('close', () => {
    clearInterval(gw.heartbeat)
    if (gw.connected) console.log(`[zigbee] Disconnected from gateway "${gw.id}"`)
    gw.connected = false
    if (gw.ws !== ws || gw.closed) return
    gw.reconnect = setTimeout(() => connect(gw), gw.backoff)
    gw.reconnect.unref?.()
    gw.backoff = Math.min(gw.backoff * 2, RECONNECT_MAX_MS)
  })
}

function closeGateway(gw) {
  gw.closed = true
  gw.connected = false
  clearTimeout(gw.reconnect)
  clearInterval(gw.heartbeat)
  try { gw.ws?.terminate() } catch {}
  gateways.delete(gw.id)
}

// Open/close connections so they match the configured gateway items
function syncGateways(items) {
  const wanted = new Map()
  for (const item of items) {
    if (!isGateway(item) || !item.url) continue
    if (!isSafeUrl(item.url)) {
      console.warn(`[zigbee] Blocked unsafe gateway URL for item "${item.id}"`)
      continue
    }
    wanted.set(item.id, wsUrl(item))
  }
  for (const gw of [...gateways.values()]) {
    if (wanted.get(gw.id) !== gw.url) closeGateway(gw)
  }
  for (const [id, url] of wanted) {
    if (gateways.has(id)) continue
    const gw = { id, url, connected: false, devices: new Map(), waiters: new Set(), closed: false, backoff: RECONNECT_MIN_MS }
    gateways.set(id, gw)
    connect(gw)
  }
}

function startZigbeeSync(intervalMs) {
  const run = () => {
    try { syncGateways(loadConfig()) } catch (err) { console.error('[zigbee] Sync failed:', err.message) }
  }
  run()
  setInterval(run, intervalMs).unref?.()
}

function stopAll() {
  for (const gw of [...gateways.values()]) closeGateway(gw)
}

// ─── Read ────────────────────────────────────────────────────────────────────

// Items powered through a plug of gatewayId: [{ device, target }]
function linkedSwitches(gatewayId, allItems) {
  return allItems
    .filter(i => i.power_switch?.gateway_id === gatewayId)
    .map(target => ({ device: target.power_switch.device, target }))
}

function findLink(gatewayId, device, allItems) {
  return linkedSwitches(gatewayId, allItems).find(l => l.device === device) || null
}

function switchInfo(gw, device, target) {
  const dev = gw?.devices.get(device)
  return {
    device,
    name: target?.name || '',
    serverId: target?.id || null,
    serverName: target?.name || null,
    // only ssh-servers get shut down first; a workplace's status is the switch state itself
    serverOnline: target?.management?.type === 'ssh-server' ? getStatus(target.id).status === 'online' : false,
    state: gw?.connected ? (dev?.state || null) : null,
    power: gw?.connected && typeof dev?.power === 'number' ? dev.power : null,
    available: !!(gw?.connected && dev && dev.availability !== 'offline'),
  }
}

// For a gateway item: connection state and the plugs that power other items
function gatewayInfo(item, allItems) {
  if (!isGateway(item)) return null
  const gw = gateways.get(item.id)
  return {
    connected: !!gw?.connected,
    switches: linkedSwitches(item.id, allItems)
      .map(({ device, target }) => switchInfo(gw, device, target))
      .sort((a, b) => a.name.localeCompare(b.name)),
  }
}

// For a powered item: its plug, if the gateway exists
function findSwitchForServer(serverId, allItems) {
  const target = allItems.find(i => i.id === serverId)
  const ps = target?.power_switch
  if (!ps) return null
  const gateway = allItems.find(i => i.id === ps.gateway_id)
  return isGateway(gateway) ? { gateway, device: ps.device, target } : null
}

function powerSwitchInfo(item, allItems) {
  const found = findSwitchForServer(item.id, allItems)
  if (!found) return null
  const info = switchInfo(gateways.get(found.gateway.id), found.device, found.target)
  const scheduleCount = (found.target.power_switch?.schedule || []).length
  return { gatewayId: found.gateway.id, gatewayName: found.gateway.name, scheduleCount, ...info }
}

// Switch-capable devices a gateway knows (for the edit form)
function getDevices(gatewayId) {
  const gw = gateways.get(gatewayId)
  if (!gw) return { connected: false, devices: [] }
  const devices = [...gw.devices.values()]
    .filter(d => d.isSwitch)
    .map(d => ({ name: d.name, state: d.state || null }))
    .sort((a, b) => a.name.localeCompare(b.name))
  return { connected: gw.connected, devices }
}

// ─── Switch ──────────────────────────────────────────────────────────────────

// Switch a plug that powers an item (no shutdown sequence, see switchPower)
function setSwitch(gatewayItem, device, state, allItems, timeoutMs = SWITCH_TIMEOUT_MS) {
  if (!['ON', 'OFF'].includes(state)) return Promise.reject(httpError(`Invalid state "${state}"`, 400))
  if (!findLink(gatewayItem.id, device, allItems)) {
    return Promise.reject(httpError(`Device "${device}" does not power any item`, 404))
  }
  return sendState(gatewayItem.id, device, state, timeoutMs)
}

// Test toggle from the edit form: any switch the gateway knows (also not yet saved links), without
// the shutdown sequence. So it refuses to cut the power of a linked server that is online.
function testSwitch(gatewayItem, device, state, allItems, timeoutMs = SWITCH_TIMEOUT_MS) {
  if (!['ON', 'OFF'].includes(state)) return Promise.reject(httpError(`Invalid state "${state}"`, 400))
  const gw = gateways.get(gatewayItem.id)
  const server = findLink(gatewayItem.id, device, allItems)?.target || null
  if (!server && !gw?.devices.get(device)?.isSwitch) {
    return Promise.reject(httpError(`"${device}" is not a switch known to this gateway`, 404))
  }
  if (state === 'OFF' && server?.management?.type === 'ssh-server' && getStatus(server.id).status === 'online') {
    return Promise.reject(httpError(`${server.name} is online – use the power button on its card, it shuts the server down first`, 409))
  }
  return sendState(gatewayItem.id, device, state, timeoutMs)
}

function sendState(gatewayId, device, state, timeoutMs) {
  const gw = gateways.get(gatewayId)
  if (!gw?.connected || gw.ws?.readyState !== WebSocket.OPEN) {
    return Promise.reject(httpError('Gateway is not connected', 503))
  }

  return new Promise((resolve, reject) => {
    const alreadyThere = gw.devices.get(device)?.state === state
    const done = (fn, value) => {
      clearTimeout(timer)
      gw.waiters.delete(waiter)
      fn(value)
    }
    const waiter = (name, dev) => {
      if (name === device && dev.state === state) done(resolve, { state })
    }
    const timer = setTimeout(() => done(reject, new Error(`No response from "${device}" within ${Math.round(timeoutMs / 1000)}s`)), timeoutMs)
    gw.waiters.add(waiter)
    gw.ws.send(JSON.stringify({ topic: `${device}/set`, payload: { state } }), err => {
      if (err) return done(reject, err)
      // Zigbee2MQTT does not always echo an unchanged state
      if (alreadyThere) done(resolve, { state })
    })
  })
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

function shutdownCommand(os) {
  return os === 'windows' ? 'shutdown /s /t 0' : 'sudo shutdown -h now'
}

// Switch a configured device. Switching off a device that powers an online ssh-server shuts the
// server down over SSH first and only cuts the power once it is unreachable.
async function switchPower(gatewayItem, device, on, allItems, opts = {}) {
  const link = findLink(gatewayItem.id, device, allItems)
  if (!link) throw httpError(`Device "${device}" does not power any item`, 404)
  const server = link.target
  const label = `${server.name} (${device})`

  if (on) {
    await setSwitch(gatewayItem, device, 'ON', allItems)
    return { success: true, output: `${label} switched on` }
  }

  const mgmt = server.management
  if (mgmt?.type !== 'ssh-server') {
    await setSwitch(gatewayItem, device, 'OFF', allItems)
    return { success: true, output: `${label} switched off` }
  }
  if (isLocalHost(mgmt.host)) {
    throw httpError(`"${server.name}" runs the dashboard itself and cannot be switched off from here`, 400)
  }

  const pollMs = opts.pollMs ?? SHUTDOWN_POLL_MS
  const shutdownTimeoutMs = opts.shutdownTimeoutMs ?? SHUTDOWN_TIMEOUT_MS
  const offDelayMs = opts.offDelayMs ?? POWER_OFF_DELAY_MS
  const port = mgmt.port || 22
  const isOnline = async () => (await tcpPing(mgmt.host, port, 5000)).status === 'online'

  let shutDown = false
  let note = ''
  if (await isOnline()) {
    let sshError = null
    // Linux/macOS: announce the shutdown to logged-in users first (terminals + desktop dialog), who can cancel it
    const announce = supportsAnnouncement(mgmt.os)
    const warningS = opts.warningS ?? warningMinutes(server) * 60
    try {
      const r = announce
        ? await runAnnouncement({ ...mgmt, port }, warningS)
        : await runSshCommand({
          host: mgmt.host, port, user: mgmt.user, keyPath: mgmt.ssh_key,
          command: shutdownCommand(mgmt.os), timeoutMs: 8000, commandTimeoutMs: 30000,
        })
      if (announce) {
        const summary = describeStatus(r.status)
        if (r.code === EXIT_CANCELLED) {
          throw httpError(`Shutdown of "${server.name}" was cancelled (${cancelledBy(r.status)}) – power left on`, 409)
        }
        note = summary ? ` (announced: ${summary})` : ''
      }
      // code is null when the connection drops because the server goes down
      if (r.code != null && r.code !== 0) {
        throw httpError(`Shutdown of "${server.name}" failed: ${r.stderr || r.stdout || `exit code ${r.code}`} – power left on`, 502)
      }
    } catch (err) {
      if (err.statusCode) throw err
      sshError = err // the connection may break while the server goes down; the wait below decides
    }

    const deadline = Date.now() + shutdownTimeoutMs
    while (await isOnline()) {
      if (Date.now() >= deadline) {
        throw httpError(`"${server.name}" is still online after ${Math.round(shutdownTimeoutMs / 1000)}s` +
          `${sshError ? ` (${sshError.message})` : ''} – power left on`, 504)
      }
      await sleep(pollMs)
    }
    // SSH stops before the disks are synced and the machine is really off
    await sleep(offDelayMs)
    shutDown = true
  }

  await setSwitch(gatewayItem, device, 'OFF', allItems)
  return { success: true, output: shutDown ? `${server.name} shut down${note}, ${label} switched off` : `${label} switched off` }
}

module.exports = {
  syncGateways, startZigbeeSync, stopAll, gatewayInfo, powerSwitchInfo, findSwitchForServer, findLink, getDevices,
  setSwitch, testSwitch, switchPower, wsUrl, shutdownCommand,
}

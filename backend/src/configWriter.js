'use strict'

const fs = require('fs')
const yaml = require('js-yaml')
const { normalizeItems, canHavePowerSwitch } = require('./itemShape')
const { validateSchedule, cleanSchedule } = require('./powerSchedule')
const { WARNING_MINUTES, DEFAULT_WARNING_MINUTES } = require('./shutdownAnnounce')

const CONFIG_PATH = process.env.CONFIG_PATH || '/app/config/items.yml'
const SECRETS_PREFIX = '/app/config/secrets/'

const ALLOWED_CATEGORIES = ['project', 'server', 'tool', 'zigbee-gateway', 'workplace']
const ALLOWED_MANAGEMENT_TYPES = ['ssh-server', 'ssh-compose']
// seclog source names: an app ("nextcloud-home") or a vhost ("todo.example.com")
const SECURITY_SOURCE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/
const MAX_SECURITY_SOURCES = 20

// A single emoji: pictographs, flags, keycaps, ZWJ sequences, variation selectors, tag sequences
const EMOJI_RE = /^(?=.*[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3])[\p{Emoji}\p{Emoji_Component}\u200d\ufe0f\u{e0020}-\u{e007f}]+$/u

// Uploaded icons are stored inline as base64 data URIs
const MAX_ICON_IMAGE_BYTES = 256 * 1024
const ICON_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml', 'image/x-icon']

// Decode and check an uploaded icon → normalized data URI, or null if invalid
function normalizeIconImage(value) {
  if (typeof value !== 'string') return null
  const m = /^data:image\/[a-z0-9.+-]+;base64,([a-z0-9+/=\s]+)$/i.exec(value.trim())
  if (!m) return null
  const body = Buffer.from(m[1].replace(/\s+/g, ''), 'base64')
  if (body.length === 0 || body.length > MAX_ICON_IMAGE_BYTES) return null
  const type = require('./icons').sniffImageType(body)
  if (!ICON_IMAGE_TYPES.includes(type)) return null
  return `data:${type};base64,${body.toString('base64')}`
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function slugify(name) {
  return name.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

function generateId(name, existingIds) {
  const base = slugify(name)
  if (!existingIds.includes(base)) return base
  let i = 2
  while (existingIds.includes(`${base}-${i}`)) i++
  return `${base}-${i}`
}

function readItems() {
  const raw = fs.readFileSync(CONFIG_PATH, 'utf8')
  return normalizeItems(yaml.load(raw)?.items || [])
}

function writeItems(items) {
  const content = yaml.dump({ items }, { lineWidth: 120 })
  fs.writeFileSync(CONFIG_PATH, content, 'utf8')
}

// ─── Validation ──────────────────────────────────────────────────────────────

const MIN_CHECK_INTERVAL_S = 10
const MAX_CHECK_INTERVAL_S = 86400

function isIntInRange(value, min, max) {
  const n = Number(value)
  return value !== '' && Number.isInteger(n) && n >= min && n <= max
}

// storage_warnings: [{ mount: '/', percent: 90 }] — warn when usage of the mount reaches percent
function validateStorageWarnings(list) {
  if (list == null) return null
  if (!Array.isArray(list)) return 'must be a list'
  const seen = new Set()
  for (const entry of list) {
    const mount = typeof entry?.mount === 'string' ? entry.mount.trim() : ''
    if (!mount || mount.length > 256) return 'each entry needs a mount point'
    if (seen.has(mount)) return `mount point "${mount}" is listed twice`
    seen.add(mount)
    const percent = Number(entry.percent)
    if (!Number.isInteger(percent) || percent < 1 || percent > 100) {
      return `percentage for "${mount}" must be a whole number between 1 and 100`
    }
  }
  return null
}

// storage_monitoring: [{ path: '/srv/data', max_gb: 50 }] — warn when the usage within path reaches max_gb.
// Without max_gb the path is only measured (shown in the server details), never warned about.
// Paths are quoted in shell/PowerShell commands, so quotes and other special characters are not allowed.
const MONITOR_PATH_RE = /^(\/|[A-Za-z]:\\)[A-Za-z0-9/\\._ -]*$/
const MAX_MONITOR_GB = 1000000

function validateStorageMonitoring(list) {
  if (list == null) return null
  if (!Array.isArray(list)) return 'must be a list'
  const seen = new Set()
  for (const entry of list) {
    const path = typeof entry?.path === 'string' ? entry.path.trim() : ''
    if (!path || path.length > 256) return 'each entry needs a path'
    if (!MONITOR_PATH_RE.test(path)) {
      return `path "${path}" must be absolute and only contain letters, numbers, spaces, /, \\, ., -, _`
    }
    if (seen.has(path)) return `path "${path}" is listed twice`
    seen.add(path)
    if (entry.max_gb === '' || entry.max_gb == null) continue
    const maxGb = Number(entry.max_gb)
    if (!Number.isFinite(maxGb) || maxGb <= 0 || maxGb > MAX_MONITOR_GB) {
      return `limit for "${path}" must be a number of GB greater than 0, or empty`
    }
  }
  return null
}

// Zigbee2MQTT friendly names; no "/" so a name can never address bridge/... or another topic
const ZIGBEE_DEVICE_RE = /^[A-Za-z0-9 _.-]{1,64}$/

// power_switch: { gateway_id: 'zigbee2mqtt', device: 'Steckdose4' }
function validatePowerSwitch(ps) {
  if (typeof ps !== 'object' || Array.isArray(ps)) return 'must be an object with gateway_id and device'
  if (typeof ps.gateway_id !== 'string' || !/^[a-z0-9-]+$/.test(ps.gateway_id)) return 'choose a zigbee gateway'
  const device = typeof ps.device === 'string' ? ps.device.trim() : ''
  if (!device) return 'enter the device name'
  if (!ZIGBEE_DEVICE_RE.test(device) || /^bridge\b/i.test(device)) {
    return `device "${device}" may only contain letters, numbers, spaces, ., -, _ (max. 64)`
  }
  if (ps.shutdown_warning != null && !WARNING_MINUTES.includes(ps.shutdown_warning)) {
    return `shutdown warning must be one of ${WARNING_MINUTES.join(', ')} minutes`
  }
  return validateSchedule(ps.schedule)
}

function validate(data) {
  const errors = {}

  if (!data.name || !String(data.name).trim()) errors.name = 'required'
  const isWorkplace = data.category === 'workplace'
  const urlOptional = isWorkplace || data.category === 'server' || data.management?.type === 'ssh-server'
  if (!urlOptional && (!data.url || !String(data.url).trim())) errors.url = 'required'

  if (data.category && !ALLOWED_CATEGORIES.includes(data.category)) {
    errors.category = `must be one of: ${ALLOWED_CATEGORIES.join(', ')}`
  }
  if (data.id && !/^[a-z0-9-]+$/.test(data.id)) {
    errors.id = 'must contain only lowercase letters, numbers, and hyphens'
  }

  if (data.icon_emoji != null && data.icon_emoji !== '') {
    if (typeof data.icon_emoji !== 'string' || data.icon_emoji.length > 32 || !EMOJI_RE.test(data.icon_emoji)) {
      errors.icon_emoji = 'must be a single emoji'
    }
  }

  if (data.icon_image != null && data.icon_image !== '' && !normalizeIconImage(data.icon_image)) {
    errors.icon_image = `must be a PNG, JPEG, GIF, WebP, SVG or ICO image of at most ${MAX_ICON_IMAGE_BYTES / 1024} KB`
  }

  if (data.security_sources != null) {
    const list = data.security_sources
    if (!Array.isArray(list) || list.length > MAX_SECURITY_SOURCES ||
        !list.every(v => typeof v === 'string' && SECURITY_SOURCE_RE.test(v.trim()))) {
      errors.security_sources = `up to ${MAX_SECURITY_SOURCES} app names or domains (letters, numbers, . _ -)`
    }
  }

  const mgmt = data.management
  if (isWorkplace && mgmt) errors['management.type'] = 'workplace items have no management'
  // Zigbee2MQTT settings of a gateway item (ignored for other categories)
  const zigbee = data.category === 'zigbee-gateway' ? data.zigbee : null
  if (zigbee?.token_file && !String(zigbee.token_file).startsWith(SECRETS_PREFIX)) {
    errors['zigbee.token_file'] = `must start with ${SECRETS_PREFIX}`
  }

  // The zigbee plug that powers the item (ssh-servers and workplaces only)
  if (data.power_switch != null) {
    const psError = !canHavePowerSwitch(data) ? 'only server, ssh-server and workplace items can have a power switch'
      : validatePowerSwitch(data.power_switch)
    if (psError) errors.power_switch = psError
  }
  if (mgmt) {
    if (!ALLOWED_MANAGEMENT_TYPES.includes(mgmt.type)) {
      errors['management.type'] = `must be one of: ${ALLOWED_MANAGEMENT_TYPES.join(', ')}`
    } else if (mgmt.type === 'ssh-compose') {
      if (!mgmt.server_id) errors['management.server_id'] = 'required'
      if (!mgmt.compose_dir) {
        errors['management.compose_dir'] = 'required for ssh-compose'
      } else if (!/^[a-zA-Z0-9/._-]+$/.test(mgmt.compose_dir)) {
        errors['management.compose_dir'] = 'must only contain letters, numbers, /, ., -, _'
      }
      if (mgmt.compose_file && !/^[a-zA-Z0-9/._-]+$/.test(mgmt.compose_file)) {
        errors['management.compose_file'] = 'must only contain letters, numbers, /, ., -, _'
      }
      if (mgmt.compose_service && !/^[a-zA-Z0-9._-]+$/.test(mgmt.compose_service)) {
        errors['management.compose_service'] = 'must only contain letters, numbers, ., -, _'
      }
    } else {
      if (!mgmt.host) errors['management.host'] = 'required'
      if (!mgmt.user) errors['management.user'] = 'required'
      if (!mgmt.ssh_key) {
        errors['management.ssh_key'] = 'required'
      } else if (!String(mgmt.ssh_key).startsWith(SECRETS_PREFIX)) {
        errors['management.ssh_key'] = `must start with ${SECRETS_PREFIX}`
      }
      const swError = validateStorageWarnings(mgmt.storage_warnings)
      if (swError) errors['management.storage_warnings'] = swError
      const smError = validateStorageMonitoring(mgmt.storage_monitoring)
      if (smError) errors['management.storage_monitoring'] = smError
      for (const key of ['cpu_warning', 'memory_warning']) {
        if (mgmt[key] != null && !isIntInRange(mgmt[key], 1, 100)) {
          errors[`management.${key}`] = 'must be a whole number between 1 and 100'
        }
      }
      if (mgmt.check_interval != null && !isIntInRange(mgmt.check_interval, MIN_CHECK_INTERVAL_S, MAX_CHECK_INTERVAL_S)) {
        errors['management.check_interval'] = `must be between ${MIN_CHECK_INTERVAL_S} and ${MAX_CHECK_INTERVAL_S} seconds`
      }
    }
  }

  return Object.keys(errors).length ? errors : null
}

// ─── Build a clean item object ────────────────────────────────────────────────

function buildItem(data, id) {
  const item = {
    id,
    name: data.name.trim(),
    category: data.category || 'project',
  }
  // workplaces only have the main fields: no url, health check or security sources
  const isWorkplace = item.category === 'workplace'
  if (!isWorkplace && data.url?.trim()) item.url = data.url.trim()

  if (data.description?.trim()) item.description = data.description.trim()
  if (!isWorkplace && data.health_check?.trim()) item.health_check = data.health_check.trim()
  if (data.icon_emoji) item.icon_emoji = data.icon_emoji
  else {
    if (data.icon_image) item.icon_image = normalizeIconImage(data.icon_image)
    if (data.icon_invert_dark === true) item.icon_invert_dark = true
  }

  const tags = (data.tags || []).map(t => String(t).trim()).filter(Boolean)
  if (tags.length) item.tags = tags

  const sources = [...new Set((data.security_sources || []).map(t => String(t).trim().toLowerCase()).filter(Boolean))]
  if (sources.length && !isWorkplace) item.security_sources = sources

  if (item.category === 'zigbee-gateway') {
    item.zigbee = {}
    if (data.zigbee?.token_file) item.zigbee.token_file = String(data.zigbee.token_file).trim()
  }
  if (data.power_switch) {
    item.power_switch = { gateway_id: data.power_switch.gateway_id, device: data.power_switch.device.trim() }
    const schedule = cleanSchedule(data.power_switch.schedule)
    if (schedule.length) item.power_switch.schedule = schedule
    // lead time of the announced shutdown (ssh-servers); the default is not written
    const warning = data.power_switch.shutdown_warning
    if (data.management?.type === 'ssh-server' && warning != null && warning !== DEFAULT_WARNING_MINUTES) {
      item.power_switch.shutdown_warning = warning
    }
  }

  const mgmt = data.management
  if (mgmt) {
    if (mgmt.type === 'ssh-compose') {
      item.management = {
        type: 'ssh-compose',
        server_id: mgmt.server_id,
        compose_dir: mgmt.compose_dir,
      }
      if (mgmt.compose_file?.trim()) {
        item.management.compose_file = mgmt.compose_file.trim()
      }
      if (mgmt.compose_service?.trim()) {
        item.management.compose_service = mgmt.compose_service.trim()
      }
    } else {
      item.management = {
        type: mgmt.type,
        host: mgmt.host,
        port: mgmt.port ? Number(mgmt.port) : 22,
        user: mgmt.user,
        ssh_key: mgmt.ssh_key,
        os: mgmt.os || 'linux',
      }
      if (mgmt.allow_reboot === false) {
        item.management.allow_reboot = false
      }
      if (mgmt.check_interval != null) item.management.check_interval = Number(mgmt.check_interval)
      if (mgmt.cpu_warning != null) item.management.cpu_warning = Number(mgmt.cpu_warning)
      if (mgmt.memory_warning != null) item.management.memory_warning = Number(mgmt.memory_warning)
      if (mgmt.storage_warnings?.length) {
        item.management.storage_warnings = mgmt.storage_warnings.map(w => ({
          mount: w.mount.trim(),
          percent: Number(w.percent),
        }))
      }
      if (mgmt.storage_monitoring?.length) {
        item.management.storage_monitoring = mgmt.storage_monitoring.map(e => (
          e.max_gb === '' || e.max_gb == null
            ? { path: e.path.trim() }
            : { path: e.path.trim(), max_gb: Number(e.max_gb) }
        ))
      }
    }
  }

  return item
}

// ─── Server reference check ───────────────────────────────────────────────────

function refError(message, field, fieldMsg) {
  const err = new Error(message)
  err.statusCode = 400
  err.fields = { [field]: fieldMsg }
  return err
}

// The gateway must exist, and a plug may power only one item
function checkSwitchRefs(data, existing, ownId) {
  const ps = data.power_switch
  if (!ps) return
  const gateway = existing.find(i => i.id === ps.gateway_id)
  if (!gateway || gateway.id === ownId || gateway.category !== 'zigbee-gateway') {
    throw refError(`Gateway "${ps.gateway_id}" not found`, 'power_switch', `"${ps.gateway_id}" is not a zigbee gateway`)
  }
  const device = ps.device.trim()
  const other = existing.find(i => i.id !== ownId && i.power_switch?.gateway_id === ps.gateway_id && i.power_switch.device === device)
  if (other) {
    throw refError(`Switch "${device}" already powers "${other.id}"`, 'power_switch',
      `"${device}" already powers ${other.name || other.id}`)
  }
}

// Drop the power_switch of items powered through gatewayId (gateway deleted or no gateway any more)
function unlinkSwitches(items, gatewayId) {
  return items.map(i => {
    if (i.power_switch?.gateway_id !== gatewayId) return i
    const { power_switch: _unlinked, ...rest } = i
    return rest
  })
}

function checkServerRef(data, existing) {
  if (data.management?.type === 'ssh-compose' && data.management.server_id) {
    const server = existing.find(i => i.id === data.management.server_id)
    if (!server) {
      const err = new Error(`Server "${data.management.server_id}" not found`)
      err.statusCode = 400
      err.fields = { 'management.server_id': 'referenced server not found' }
      throw err
    }
    if (server.management?.type !== 'ssh-server') {
      const err = new Error(`Item "${data.management.server_id}" does not have ssh-server management`)
      err.statusCode = 400
      err.fields = { 'management.server_id': 'referenced item must have ssh-server management' }
      throw err
    }
  }
}

// ─── Public API ───────────────────────────────────────────────────────────────

function addItem(data) {
  const errors = validate(data)
  if (errors) {
    const err = new Error('Validation failed')
    err.statusCode = 400
    err.fields = errors
    throw err
  }

  const existing = readItems()
  checkServerRef(data, existing)
  checkSwitchRefs(data, existing, null)
  const existingIds = existing.map(i => i.id)
  const id = data.id || generateId(data.name, existingIds)

  if (existingIds.includes(id)) {
    const err = new Error(`ID "${id}" already exists`)
    err.statusCode = 409
    throw err
  }

  const item = buildItem(data, id)
  writeItems([...existing, item])
  return item
}

function updateItem(id, data) {
  if (data.id && data.id !== id) {
    const err = new Error('Item ID cannot be changed')
    err.statusCode = 400
    throw err
  }

  const errors = validate(data)
  if (errors) {
    const err = new Error('Validation failed')
    err.statusCode = 400
    err.fields = errors
    throw err
  }

  const existing = readItems()
  checkServerRef(data, existing)
  checkSwitchRefs(data, existing, id)
  const idx = existing.findIndex(i => i.id === id)
  if (idx === -1) {
    const err = new Error('Item not found')
    err.statusCode = 404
    throw err
  }

  const item = buildItem(data, id)
  let updated = [...existing]
  updated[idx] = item
  if (item.category !== 'zigbee-gateway') updated = unlinkSwitches(updated, id)
  writeItems(updated)
  return item
}

function deleteItem(id) {
  const existing = readItems()
  const idx = existing.findIndex(i => i.id === id)
  if (idx === -1) {
    const err = new Error('Item not found')
    err.statusCode = 404
    throw err
  }
  writeItems(unlinkSwitches(existing.filter(i => i.id !== id), id))
}

function importConfig(items) {
  const oldContent = fs.readFileSync(CONFIG_PATH, 'utf8')
  writeItems(items)
  try {
    // Validate by re-parsing; loadConfig is required lazily to avoid circular dep
    require('./config').loadConfig()
  } catch (err) {
    fs.writeFileSync(CONFIG_PATH, oldContent, 'utf8')
    const e = new Error(`Invalid config: ${err.message}`)
    e.statusCode = 400
    throw e
  }
}

module.exports = { addItem, updateItem, deleteItem, generateId, slugify, validate, buildItem, readItems, importConfig }

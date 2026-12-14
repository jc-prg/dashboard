'use strict'

const fs = require('fs')
const yaml = require('js-yaml')
const { normalizeItems, canHavePowerSwitch } = require('./itemShape')
const { validateSchedule, cleanSchedule } = require('./powerSchedule')
const { WARNING_MINUTES } = require('./shutdownAnnounce')

const CONFIG_PATH = process.env.CONFIG_PATH || '/app/config/items.yml'

const MANAGEMENT_ACTIONS = {
  'ssh-server': ['reboot'],
  'ssh-compose': ['start', 'stop', 'restart'],
}

function loadConfig() {
  const raw = fs.readFileSync(CONFIG_PATH, 'utf8')
  const parsed = yaml.load(raw)
  const items = normalizeItems(parsed?.items || [])

  const mapped = items.map((item, i) => {
    if (!item.id) throw new Error(`Item at index ${i} missing required field: id`)
    if (!item.name) throw new Error(`Item "${item.id}" missing required field: name`)
    const isWorkplace = item.category === 'workplace'
    // servers and workplaces need no url (servers are checked over SSH if they have ssh-server management)
    if (!item.url && !isWorkplace && item.category !== 'server' && item.management?.type !== 'ssh-server') throw new Error(`Item "${item.id}" missing required field: url`)

    const mgmt = item.management || null
    if (isWorkplace && mgmt) throw new Error(`Item "${item.id}" workplace items have no management`)
    if (mgmt) {
      const allowed = Object.keys(MANAGEMENT_ACTIONS)
      if (!allowed.includes(mgmt.type)) {
        throw new Error(`Item "${item.id}" unknown management.type: "${mgmt.type}". Must be one of: ${allowed.join(', ')}`)
      }
      if (mgmt.type === 'ssh-compose') {
        if (!mgmt.server_id) throw new Error(`Item "${item.id}" ssh-compose management missing required field: server_id`)
        if (!mgmt.compose_dir) throw new Error(`Item "${item.id}" ssh-compose management missing required field: compose_dir`)
      } else {
        if (!mgmt.host) throw new Error(`Item "${item.id}" management missing required field: host`)
        if (!mgmt.user) throw new Error(`Item "${item.id}" management missing required field: user`)
        if (!mgmt.ssh_key) throw new Error(`Item "${item.id}" management missing required field: ssh_key`)
      }
    }

    // Zigbee2MQTT gateway settings (only token_file; the plugs are named by the powered items)
    const isGateway = item.category === 'zigbee-gateway'
    if (item.zigbee && !isGateway) throw new Error(`Item "${item.id}" zigbee settings require category zigbee-gateway`)
    const zigbee = isGateway ? { ...(item.zigbee || {}) } : null

    // The zigbee plug that powers this item (toggled through POST /api/items/:gateway/switches/:device/:state)
    const ps = item.power_switch || null
    if (ps) {
      if (!canHavePowerSwitch(item)) throw new Error(`Item "${item.id}" power_switch is only allowed on server, ssh-server or workplace items`)
      if (!ps.gateway_id || !ps.device) throw new Error(`Item "${item.id}" power_switch needs gateway_id and device`)
      const scheduleError = validateSchedule(ps.schedule)
      if (scheduleError) throw new Error(`Item "${item.id}" power_switch: ${scheduleError}`)
      if (ps.shutdown_warning != null && !WARNING_MINUTES.includes(ps.shutdown_warning)) {
        throw new Error(`Item "${item.id}" power_switch.shutdown_warning must be one of ${WARNING_MINUTES.join(', ')} (minutes)`)
      }
    }

    let actions = mgmt ? (MANAGEMENT_ACTIONS[mgmt.type] || []) : []
    if (mgmt?.type === 'ssh-server' && mgmt.allow_reboot === false) {
      actions = actions.filter(a => a !== 'reboot')
    }

    return {
      id: item.id,
      name: item.name,
      category: item.category || 'project',
      description: item.description || '',
      // workplaces are only powered by a switch: no url, no health check
      url: isWorkplace ? null : item.url || null,
      health_check: isWorkplace ? null : item.health_check || null,
      icon_emoji: item.icon_emoji || null,
      icon_image: item.icon_image || null,
      icon_invert_dark: item.icon_invert_dark === true,
      tags: item.tags || [],
      security_sources: item.security_sources || [],
      management: mgmt,
      zigbee,
      power_switch: ps ? {
        gateway_id: ps.gateway_id, device: ps.device, schedule: cleanSchedule(ps.schedule),
        ...(ps.shutdown_warning != null ? { shutdown_warning: ps.shutdown_warning } : {}),
      } : null,
      actions,
    }
  })

  // Validate ssh-compose server_id cross-references
  for (const item of mapped) {
    if (item.management?.type === 'ssh-compose') {
      const server = mapped.find(i => i.id === item.management.server_id)
      if (!server) {
        throw new Error(`Item "${item.id}" references unknown server_id: "${item.management.server_id}"`)
      }
      if (server.management?.type !== 'ssh-server') {
        throw new Error(`Item "${item.id}" references "${item.management.server_id}" which does not have ssh-server management`)
      }
    }
  }

  // Validate power_switch -> gateway references; a plug powers at most one item
  const plugs = new Map()
  for (const item of mapped) {
    const ps = item.power_switch
    if (!ps) continue
    const gateway = mapped.find(i => i.id === ps.gateway_id)
    if (!gateway?.zigbee) {
      throw new Error(`Item "${item.id}" power_switch references "${ps.gateway_id}" which is not a zigbee-gateway item`)
    }
    const key = `${ps.gateway_id}\u0000${ps.device}`
    if (plugs.has(key)) {
      throw new Error(`Switch "${ps.device}" of "${ps.gateway_id}" powers more than one item ("${plugs.get(key)}", "${item.id}")`)
    }
    plugs.set(key, item.id)
  }

  return mapped
}

module.exports = { loadConfig, MANAGEMENT_ACTIONS }

'use strict'

const fs = require('fs')
const yaml = require('js-yaml')

const CONFIG_PATH = process.env.CONFIG_PATH || '/app/config/items.yml'

const MANAGEMENT_ACTIONS = {
  'ssh-server': ['reboot'],
  'ssh-compose': ['start', 'stop', 'restart'],
  // switches are toggled through POST /api/items/:id/switches/:device/:state, not generic actions
  'zigbee-gateway': [],
}

function loadConfig() {
  const raw = fs.readFileSync(CONFIG_PATH, 'utf8')
  const parsed = yaml.load(raw)
  const items = parsed?.items || []

  const mapped = items.map((item, i) => {
    if (!item.id) throw new Error(`Item at index ${i} missing required field: id`)
    if (!item.name) throw new Error(`Item "${item.id}" missing required field: name`)
    if (!item.url && item.management?.type !== 'ssh-server') throw new Error(`Item "${item.id}" missing required field: url`)

    const mgmt = item.management || null
    if (mgmt) {
      const allowed = Object.keys(MANAGEMENT_ACTIONS)
      if (!allowed.includes(mgmt.type)) {
        throw new Error(`Item "${item.id}" unknown management.type: "${mgmt.type}". Must be one of: ${allowed.join(', ')}`)
      }
      if (mgmt.type === 'zigbee-gateway') {
        if (item.category !== 'zigbee-gateway') throw new Error(`Item "${item.id}" zigbee-gateway management requires category zigbee-gateway`)
        if (mgmt.switches != null && !Array.isArray(mgmt.switches)) throw new Error(`Item "${item.id}" management.switches must be a list`)
        const devices = new Set()
        for (const sw of mgmt.switches || []) {
          if (!sw?.device) throw new Error(`Item "${item.id}" has a switch without device`)
          if (devices.has(sw.device)) throw new Error(`Item "${item.id}" lists switch "${sw.device}" twice`)
          devices.add(sw.device)
        }
      } else if (mgmt.type === 'ssh-compose') {
        if (!mgmt.server_id) throw new Error(`Item "${item.id}" ssh-compose management missing required field: server_id`)
        if (!mgmt.compose_dir) throw new Error(`Item "${item.id}" ssh-compose management missing required field: compose_dir`)
      } else {
        if (!mgmt.host) throw new Error(`Item "${item.id}" management missing required field: host`)
        if (!mgmt.user) throw new Error(`Item "${item.id}" management missing required field: user`)
        if (!mgmt.ssh_key) throw new Error(`Item "${item.id}" management missing required field: ssh_key`)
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
      url: item.url || null,
      health_check: item.health_check || null,
      icon_emoji: item.icon_emoji || null,
      icon_image: item.icon_image || null,
      icon_invert_dark: item.icon_invert_dark === true,
      tags: item.tags || [],
      security_sources: item.security_sources || [],
      management: mgmt,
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

  // Validate zigbee switch -> server cross-references; a server is powered by at most one switch
  const powered = new Map()
  for (const item of mapped) {
    if (item.management?.type !== 'zigbee-gateway') continue
    for (const sw of item.management.switches || []) {
      if (!sw.server_id) continue
      const server = mapped.find(i => i.id === sw.server_id)
      if (!server || server.management?.type !== 'ssh-server') {
        throw new Error(`Item "${item.id}" switch "${sw.device}" references "${sw.server_id}" which is not an ssh-server item`)
      }
      if (powered.has(sw.server_id)) {
        throw new Error(`Server "${sw.server_id}" is linked to more than one switch ("${powered.get(sw.server_id)}", "${sw.device}")`)
      }
      powered.set(sw.server_id, sw.device)
    }
  }

  return mapped
}

module.exports = { loadConfig, MANAGEMENT_ACTIONS }

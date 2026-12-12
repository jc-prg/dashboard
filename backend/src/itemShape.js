'use strict'

// Older shapes of zigbee settings, converted when items.yml is read (the next write stores the new shape):
//  1. `management: { type: zigbee-gateway, token_file, switches }` on the gateway
//  2. `zigbee: { token_file, switches: [{ device, name?, server_id? }] }` on the gateway
// Now the gateway only keeps `zigbee: { token_file }` and each powered item (server, ssh-server or workplace)
// names its plug: `power_switch: { gateway_id, device }`. Switches without a linked item are dropped.
function normalizeItem(item) {
  if (item?.management?.type !== 'zigbee-gateway') return item
  const { type: _type, ...zigbee } = item.management
  const { management: _legacy, ...rest } = item
  return { ...rest, zigbee: { ...zigbee, ...(item.zigbee || {}) } }
}

function normalizeItems(items) {
  const list = items.map(normalizeItem)
  const links = new Map() // target id -> power_switch
  const result = list.map(item => {
    if (!Array.isArray(item?.zigbee?.switches)) return item
    for (const sw of item.zigbee.switches) {
      if (sw?.server_id && sw.device && !links.has(sw.server_id)) {
        links.set(sw.server_id, { gateway_id: item.id, device: sw.device })
      }
    }
    const { switches: _moved, ...zigbee } = item.zigbee
    return { ...item, zigbee }
  })
  if (links.size === 0) return result
  return result.map(item => (links.has(item?.id) && !item.power_switch
    ? { ...item, power_switch: links.get(item.id) }
    : item))
}

// Items that can be powered by a zigbee switch: servers (any management), ssh-servers and workplaces
function canHavePowerSwitch(item) {
  return item?.category === 'workplace' || item?.category === 'server' || item?.management?.type === 'ssh-server'
}

module.exports = { normalizeItem, normalizeItems, canHavePowerSwitch }

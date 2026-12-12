'use strict'

// Scheduled power switching: items with a zigbee plug (power_switch) may list
//   schedule: [{ time: 'HH:MM', days: daily | [mon, tue, …], action: on | off }]
// Every tick the entries due in the current minute (local time, TZ) run once:
// "on" switches on unless the plug is already on, "off" switches off unless it is already off.
// Off goes through switchPower, so a linked online ssh-server is shut down over SSH first.

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
const MAX_ENTRIES = 20

// 'daily' or a list of day names -> sorted list of day names (null if invalid)
function normalizeDays(days) {
  if (days === 'daily') return [...DAYS]
  if (!Array.isArray(days) || days.length === 0) return null
  const set = new Set(days.map(d => String(d).toLowerCase()))
  if ([...set].some(d => !DAYS.includes(d))) return null
  return DAYS.filter(d => set.has(d))
}

function validateSchedule(list) {
  if (list == null) return null
  if (!Array.isArray(list)) return 'schedule must be a list'
  if (list.length > MAX_ENTRIES) return `at most ${MAX_ENTRIES} scheduled events`
  for (const e of list) {
    if (typeof e !== 'object' || e === null) return 'invalid scheduled event'
    if (!TIME_RE.test(String(e.time))) return `time "${e.time}" must be HH:MM`
    if (!normalizeDays(e.days)) return `days of ${e.time} must be "daily" or weekdays (${DAYS.join(', ')})`
    if (!['on', 'off'].includes(e.action)) return `action of ${e.time} must be on or off`
  }
  return null
}

// Clean form for items.yml: all seven days are written as 'daily'
function cleanSchedule(list) {
  return (list || []).map(e => {
    const days = normalizeDays(e.days)
    return { time: String(e.time), days: days.length === DAYS.length ? 'daily' : days, action: e.action }
  })
}

// Local weekday, date and HH:MM in the configured time zone
function localNow(date = new Date(), timeZone = process.env.TZ || undefined) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).map(p => [p.type, p.value]))
  return {
    day: parts.weekday.toLowerCase().slice(0, 3),
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
  }
}

function dueEntries(items, now) {
  const due = []
  for (const item of items) {
    const schedule = item.power_switch?.schedule || []
    schedule.forEach((entry, idx) => {
      if (entry.time === now.time && (normalizeDays(entry.days) || []).includes(now.day)) {
        due.push({ item, entry, key: `${item.id}#${idx}@${now.date} ${now.time}` })
      }
    })
  }
  return due
}

function createScheduler({ loadConfig, zigbee, append, log = console }) {
  const fired = new Set()   // keys of entries that already ran in their minute
  const running = new Set() // gateway/device pairs with a scheduled switch in progress

  async function runEntry(item, entry, allItems) {
    const on = entry.action === 'on'
    const action = `scheduled power-${entry.action}`
    const info = zigbee.powerSwitchInfo(item, allItems)
    if (!info) return
    const itemName = `${item.name} / ${info.device}`
    if (info.state === (on ? 'ON' : 'OFF')) return // already there
    if (!info.available) {
      append({ type: 'action', itemId: item.id, itemName, action, success: false, error: 'switch unavailable (gateway not connected or device offline)' })
      return
    }
    const lock = `${info.gatewayId}/${info.device}`
    if (running.has(lock)) return
    running.add(lock)
    try {
      const gateway = allItems.find(i => i.id === info.gatewayId)
      const result = await zigbee.switchPower(gateway, info.device, on, allItems)
      append({ type: 'action', itemId: item.id, itemName, action, success: result.success })
      log.log(`[schedule] ${itemName}: ${result.output}`)
    } catch (err) {
      append({ type: 'action', itemId: item.id, itemName, action, success: false, error: err.message })
      log.error(`[schedule] ${itemName}: ${err.message}`)
    } finally {
      running.delete(lock)
    }
  }

  // Runs the entries due now; returns their promises (for tests)
  function tick(date = new Date()) {
    let items
    try {
      items = loadConfig()
    } catch {
      return [] // invalid config: the next tick tries again
    }
    const now = localNow(date)
    for (const key of fired) if (!key.endsWith(`@${now.date} ${now.time}`)) fired.delete(key)
    return dueEntries(items, now)
      .filter(({ key }) => !fired.has(key))
      .map(({ item, entry, key }) => {
        fired.add(key)
        return runEntry(item, entry, items)
      })
  }

  return { tick }
}

function startPowerScheduler(intervalMs = 20000) {
  const scheduler = createScheduler({
    loadConfig: require('./config').loadConfig,
    zigbee: require('./zigbee'),
    append: require('./auditLog').append,
  })
  return setInterval(() => scheduler.tick(), intervalMs)
}

module.exports = { DAYS, normalizeDays, validateSchedule, cleanSchedule, localNow, dueEntries, createScheduler, startPowerScheduler }

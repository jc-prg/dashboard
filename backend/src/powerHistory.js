'use strict'

// Power history of items powered by a zigbee plug (power_switch) whose plug reports "power" (W).
// Every POWER_SAMPLE_INTERVAL_S the current value from the zigbee cache is stored per item:
//   available + power reported        -> [tSec, watt]
//   available + OFF without power     -> [tSec, 0]  (only for plugs that reported power before)
//   unavailable                       -> nothing (gap)
// Kept for POWER_HISTORY_DAYS (max 7) in memory and saved to config/state/power-history.json
// (atomic, every 10 min and on shutdown). Plugs that never report power get no history.

const fs = require('fs')
const path = require('path')

const MAX_DAYS = 7
const MAX_POINTS = 300
const SAVE_INTERVAL_MS = 10 * 60 * 1000

function envInt(name, def) {
  const n = parseInt(process.env[name] || '', 10)
  return Number.isFinite(n) && n > 0 ? n : def
}

function createPowerHistory({
  loadConfig,
  zigbee,
  file = process.env.POWER_HISTORY_FILE || '/app/config/state/power-history.json',
  retentionDays = Math.min(envInt('POWER_HISTORY_DAYS', MAX_DAYS), MAX_DAYS),
  sampleIntervalS = envInt('POWER_SAMPLE_INTERVAL_S', 60),
  now = () => Date.now(),
  log = console,
}) {
  // itemId -> { device, samples: [[tSec, watt], …] } (an entry exists once the plug reported power)
  const history = new Map()
  let dirty = false

  const nowSec = () => Math.floor(now() / 1000)
  const cutoff = () => nowSec() - retentionDays * 86400

  function load() {
    let data
    try {
      data = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (err) {
      if (err.code !== 'ENOENT') log.error(`[power] Cannot read history: ${err.message}`)
      return
    }
    const min = cutoff()
    for (const [id, entry] of Object.entries(data?.items || {})) {
      if (typeof entry?.device !== 'string' || !Array.isArray(entry.samples)) continue
      const samples = entry.samples.filter(s => Array.isArray(s) && Number.isFinite(s[0]) && Number.isFinite(s[1]) && s[0] >= min)
      history.set(id, { device: entry.device, samples })
    }
  }

  function save() {
    if (!dirty) return
    const data = { version: 1, items: Object.fromEntries(history) }
    const tmp = `${file}.tmp`
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(tmp, JSON.stringify(data))
      fs.renameSync(tmp, file)
      dirty = false
    } catch (err) {
      log.error(`[power] Cannot write history: ${err.message}`)
    }
  }

  function prune(items) {
    const min = cutoff()
    const linked = new Map(items.filter(i => i.power_switch).map(i => [i.id, i.power_switch.device]))
    for (const [id, entry] of history) {
      // unlinked item or another plug: the old values do not belong to it any more
      if (linked.get(id) !== entry.device) { history.delete(id); dirty = true; continue }
      const idx = entry.samples.findIndex(s => s[0] >= min)
      const drop = idx === -1 ? entry.samples.length : idx
      if (drop > 0) { entry.samples.splice(0, drop); dirty = true }
    }
  }

  function sample() {
    let items
    try { items = loadConfig() } catch { return } // invalid config: try again next tick
    prune(items)
    const t = nowSec()
    for (const item of items) {
      if (!item.power_switch) continue
      const info = zigbee.powerSwitchInfo(item, items)
      if (!info?.available) continue
      let entry = history.get(item.id)
      let watt
      if (typeof info.power === 'number') watt = info.power
      else if (info.state === 'OFF' && entry) watt = 0
      else continue
      if (!entry) {
        entry = { device: info.device, samples: [] }
        history.set(item.id, entry)
      }
      entry.samples.push([t, Math.round(watt * 10) / 10])
      dirty = true
    }
  }

  function hasHistory(itemId) {
    return (history.get(itemId)?.samples.length || 0) > 0
  }

  // Samples of the last `hours`, in buckets of ≤ MAX_POINTS points, plus stats
  function query(itemId, hours) {
    const maxHours = retentionDays * 24
    const h = Math.min(Math.max(Math.round(Number(hours) || 24), 1), maxHours)
    const entry = history.get(itemId)
    const end = nowSec()
    const start = end - h * 3600
    const samples = (entry?.samples || []).filter(s => s[0] >= start)
    if (samples.length === 0) return { available: false, hours: h, maxHours }

    const bucketSec = Math.max(sampleIntervalS, Math.ceil((h * 3600) / MAX_POINTS / 60) * 60)
    const buckets = new Map()
    for (const [t, w] of samples) {
      const key = Math.floor(t / bucketSec) * bucketSec
      const b = buckets.get(key) || { sum: 0, n: 0, max: -Infinity }
      b.sum += w; b.n++; b.max = Math.max(b.max, w)
      buckets.set(key, b)
    }
    const points = [...buckets].map(([t, b]) => ({
      t: t * 1000, avg: Math.round((b.sum / b.n) * 10) / 10, max: b.max,
    }))

    // energy: each sample counts until the next one, at most two sample intervals (gaps count 0)
    let wattSec = 0
    let covered = 0
    for (let i = 0; i < samples.length; i++) {
      const next = i + 1 < samples.length ? samples[i + 1][0] : end
      const dt = Math.min(Math.max(next - samples[i][0], 0), 2 * sampleIntervalS)
      wattSec += samples[i][1] * dt
      covered += dt
    }
    const max = Math.max(...samples.map(s => s[1]))

    return {
      available: true,
      device: entry.device,
      hours: h,
      maxHours,
      bucketSeconds: bucketSec,
      start: start * 1000,
      end: end * 1000,
      since: entry.samples[0][0] * 1000,
      points,
      stats: {
        current: samples[samples.length - 1][1],
        avg: covered > 0 ? Math.round((wattSec / covered) * 10) / 10 : null,
        max,
        kwh: Math.round((wattSec / 3600 / 1000) * 1000) / 1000,
      },
    }
  }

  return { load, save, sample, prune, query, hasHistory, sampleIntervalS }
}

let instance = null

function startPowerHistory() {
  instance = createPowerHistory({ loadConfig: require('./config').loadConfig, zigbee: require('./zigbee') })
  instance.load()
  setInterval(() => instance.sample(), instance.sampleIntervalS * 1000).unref?.()
  setInterval(() => instance.save(), SAVE_INTERVAL_MS).unref?.()
  for (const sig of ['SIGTERM', 'SIGINT']) {
    process.once(sig, () => {
      instance.save()
      process.exit(0)
    })
  }
  return instance
}

// null until started (tests, or before index.js ran)
function getPowerHistory() {
  return instance
}

module.exports = { createPowerHistory, startPowerHistory, getPowerHistory, MAX_DAYS }

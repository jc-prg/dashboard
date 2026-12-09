'use strict'

const { getField } = require('../util')

const MAX_GROUPS = 10000
const MAX_ENTRIES = 5000

function groupKey(rule, ev) {
  const parts = []
  for (const f of rule.group_by) {
    const v = getField(ev, f)
    if (v === undefined || v === null || v === '') return null
    parts.push(String(v))
  }
  return parts.join('|')
}

// Stage 2, threshold rules: counters in memory (map rule|group -> entries in the window).
// exclude_duplicates: entries with the same request_id count once (proxy 401 + app auth.failed
// of one request). distinct: count different values of a field (e.g. src_ip).
class ThresholdDetector {
  constructor() {
    this.buckets = new Map()
  }

  reset() { this.buckets.clear() }

  // -> [{ rule, groupKey, count, counted, reached, bucket }] for every matching threshold rule
  observe(ev, rules, eventId) {
    const out = []
    const t = Date.parse(ev.ts)
    for (const rule of rules?.detect || []) {
      if (!rule.active || rule.type !== 'threshold' || !rule.test(ev)) continue
      const key = groupKey(rule, ev)
      if (key === null) continue
      const id = `${rule.id}\u0000${key}`
      let bucket = this.buckets.get(id)
      if (!bucket) {
        if (this.buckets.size >= MAX_GROUPS) this.evictOldest()
        bucket = []
        this.buckets.set(id, bucket)
      }
      const before = count(rule, bucket, t)
      bucket.push({
        t, id: eventId, app: ev.app, vhost: ev.vhost,
        dedup: rule.exclude_duplicates && ev.request_id ? `r:${ev.request_id}` : `e:${eventId}`,
        value: rule.distinct ? getField(ev, rule.distinct) ?? null : null,
      })
      if (bucket.length > MAX_ENTRIES) bucket.shift()
      const n = count(rule, bucket, t)
      out.push({ rule, groupKey: key, count: n, counted: n > before, reached: n >= rule.count, bucket })
    }
    return out
  }

  evictOldest() {
    let oldestKey = null
    let oldest = Infinity
    for (const [k, b] of this.buckets) {
      const last = b.length ? b[b.length - 1].t : 0
      if (last < oldest) { oldest = last; oldestKey = k }
    }
    if (oldestKey) this.buckets.delete(oldestKey)
  }

  // drop groups without entries in their window (memory)
  prune(rules, now = Date.now()) {
    const windows = new Map((rules?.detect || []).filter(r => r.type === 'threshold').map(r => [r.id, r.windowMs]))
    for (const [k, bucket] of this.buckets) {
      const w = windows.get(k.split('\u0000')[0])
      if (!w) { this.buckets.delete(k); continue }
      while (bucket.length && bucket[0].t < now - w) bucket.shift()
      if (!bucket.length) this.buckets.delete(k)
    }
  }
}

function count(rule, bucket, t) {
  while (bucket.length && bucket[0].t < t - rule.windowMs) bucket.shift()
  const inWindow = bucket.filter(e => e.t <= t)
  if (rule.distinct) return new Set(inWindow.map(e => e.value).filter(v => v !== null)).size
  return new Set(inWindow.map(e => e.dedup)).size
}

// Sequence rules: step A at least min_count times, then step B within the window, same group
// (e.g. 5 failed logins, then a successful one from the same ip). The A entries of a group are
// cleared when B completes the sequence, so one series raises one alert.
class SequenceDetector {
  constructor() { this.buckets = new Map() }

  reset() { this.buckets.clear() }

  // -> [{ rule, groupKey, count, ids }] for every completed sequence
  observe(ev, rules, eventId) {
    const out = []
    const t = Date.parse(ev.ts)
    for (const rule of rules?.detect || []) {
      if (!rule.active || rule.type !== 'sequence') continue
      const [a, b] = rule.steps
      const isA = a.test(ev)
      const isB = b.test(ev)
      if (!isA && !isB) continue
      const key = groupKey(rule, ev)
      if (key === null) continue
      const id = `${rule.id}\u0000${key}`
      let bucket = this.buckets.get(id)
      if (isA) {
        if (!bucket) {
          if (this.buckets.size >= MAX_GROUPS) this.evictOldest()
          bucket = []
          this.buckets.set(id, bucket)
        }
        bucket.push({ t, id: eventId, dedup: ev.request_id ? `r:${ev.request_id}` : `e:${eventId}` })
        if (bucket.length > MAX_ENTRIES) bucket.shift()
      }
      if (isB && bucket) {
        while (bucket.length && bucket[0].t < t - rule.windowMs) bucket.shift()
        const inWindow = bucket.filter(e => e.t <= t)
        const n = new Set(inWindow.map(e => e.dedup)).size
        if (n >= a.minCount) {
          out.push({ rule, groupKey: key, count: n, ids: [...inWindow.map(e => e.id), eventId] })
          this.buckets.delete(id)
        }
      }
    }
    return out
  }

  evictOldest() { ThresholdDetector.prototype.evictOldest.call(this) }

  prune(rules, now = Date.now()) {
    const windows = new Map((rules?.detect || []).filter(r => r.type === 'sequence').map(r => [r.id, r.windowMs]))
    for (const [k, bucket] of this.buckets) {
      const w = windows.get(k.split('\u0000')[0])
      if (!w) { this.buckets.delete(k); continue }
      while (bucket.length && bucket[0].t < now - w) bucket.shift()
      if (!bucket.length) this.buckets.delete(k)
    }
  }
}

// new_value key: the values of the key fields, null when one is missing
function valueKey(rule, ev) {
  const parts = []
  for (const f of rule.key) {
    const v = getField(ev, f)
    if (v === undefined || v === null || v === '') return null
    parts.push(String(v).toLowerCase())
  }
  return parts.join('|')
}

// Absence: a source (input app) delivered no line for longer than max_silence.
// Sources whose input never existed are "not configured" and do not alert.
// lastSeen: Map app -> { last_line_at (ISO) | null, configured: bool }
function checkAbsence(rules, lastSeen, now = Date.now()) {
  const out = []
  for (const rule of rules?.detect || []) {
    if (!rule.active || rule.type !== 'absence') continue
    for (const src of rule.sources) {
      const seen = lastSeen.get(src.app)
      if (!seen || !seen.configured) continue
      const last = seen.last_line_at ? Date.parse(seen.last_line_at) : seen.since
      const silence = now - last
      out.push({ rule, app: src.app, silenceMs: silence, silent: silence > src.maxSilenceMs, maxSilenceMs: src.maxSilenceMs })
    }
  }
  return out
}

module.exports = { ThresholdDetector, SequenceDetector, checkAbsence, groupKey, valueKey }

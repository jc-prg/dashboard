'use strict'

const { splitUri, redactPath, cut, LIMITS } = require('./redact')

const TOP_N = 10
// counters for top lists are capped so a scan from many ips cannot grow memory without limit
const MAX_KEYS = 5000

function statusClass(status) {
  return Number.isInteger(status) && status >= 100 && status < 600 ? `${Math.floor(status / 100)}xx` : 'other'
}

// One line of the proxy's sec_json log -> sanitized record (no query string, redacted path).
// Returns null for lines that are not valid JSON.
function parseLine(line) {
  let raw
  try {
    raw = JSON.parse(line)
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object') return null
  const { path, has_query } = splitUri(raw.uri)
  const ts = Date.parse(raw.ts)
  return {
    ts: Number.isNaN(ts) ? null : new Date(ts).toISOString(), // stored as UTC
    src_ip: raw.src_ip ?? null,
    vhost: raw.vhost ?? null,
    method: raw.method ?? null,
    path: redactPath(path),
    has_query,
    status: typeof raw.status === 'number' ? raw.status : null,
    bytes: raw.bytes ?? null,
    rt: raw.rt ?? null,
    ua: cut(raw.ua ?? '', LIMITS.ua),
    upstream: raw.upstream || null,
    upstream_status: raw.upstream_status || null,
    urt: raw.urt || null,
    limit_req: raw.limit_req || null,
    tls: raw.tls || null,
    request_id: raw.request_id || null,
  }
}

function bump(map, key) {
  if (!key) return
  if (!map.has(key) && map.size >= MAX_KEYS) return
  map.set(key, (map.get(key) || 0) + 1)
}

function top(map) {
  return [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, TOP_N).map(([key, count]) => ({ key, count }))
}

// In-memory view of the proxy log: ring buffer of sanitized records + counters since start.
class ProxyLog {
  constructor({ size = 1000 } = {}) {
    this.size = size
    this.buffer = []
    this.seq = 0
    this.reset()
  }

  reset() {
    this.since = new Date().toISOString()
    this.lines = 0
    this.parseErrors = 0
    this.byClass = { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0, other: 0 }
    this.rateLimited = 0
    this.ips = new Map()
    this.vhosts = new Map()
    this.lastTs = null
    this.lastReceived = null
  }

  addLine(line) {
    const rec = parseLine(line)
    if (!rec) { this.parseErrors++; return null }
    rec.seq = ++this.seq
    this.lines++
    this.byClass[statusClass(rec.status)]++
    if (rec.status === 429 || rec.limit_req === 'REJECTED') this.rateLimited++
    bump(this.ips, rec.src_ip)
    bump(this.vhosts, rec.vhost)
    if (rec.ts) this.lastTs = rec.ts
    this.lastReceived = new Date().toISOString()
    this.buffer.push(rec)
    if (this.buffer.length > this.size) this.buffer.shift()
    return rec
  }

  // newest first
  recent({ limit = 200, minStatus = 0 } = {}) {
    const out = []
    for (let i = this.buffer.length - 1; i >= 0 && out.length < limit; i--) {
      const rec = this.buffer[i]
      if (minStatus && !(rec.status >= minStatus)) continue
      out.push(rec)
    }
    return out
  }

  stats() {
    return {
      since: this.since,
      lines: this.lines,
      parse_errors: this.parseErrors,
      by_status_class: { ...this.byClass },
      rate_limited: this.rateLimited,
      top_ips: top(this.ips),
      top_vhosts: top(this.vhosts),
      last_ts: this.lastTs,
      last_received: this.lastReceived,
      buffered: this.buffer.length,
    }
  }
}

module.exports = { ProxyLog, parseLine, statusClass }

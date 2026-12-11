'use strict'

// Proxy security log (sec_json, proxy repo config/nginx/nginx.conf) -> SecEvent v1.
// Every line counts into stats_hourly; only suspicious requests become events (concept 03 §1.6).
const { splitUri, redactPath, cut, LIMITS } = require('../redact')
const { toUtc } = require('../util')
const { DEFAULT_SEVERITY } = require('./catalog')

const RECON = /^\/(status\.php|ocs\/v[12]\.php\/cloud\/capabilities)$/
const HEARTBEAT_URI = '/.well-known/seclog-heartbeat'

function classifyRequest({ path, status, limit_req }, scannerPaths) {
  if (scannerPaths && scannerPaths.test(path)) return { event: 'http.scan' }
  if (status === 404 && RECON.test(path)) return { event: 'http.recon' }
  if (status === 444) return { event: 'http.scan', tags: ['unknown-host'] }
  if (status === 401) return { event: 'http.unauthorized' }
  if (status === 403) return { event: 'http.forbidden' }
  if (status === 429 || limit_req === 'REJECTED') return { event: 'http.ratelimited' }
  if (status >= 500) return { event: 'http.error' }
  return null
}

function normalizeNginxJson(line, ctx) {
  let raw
  try { raw = JSON.parse(line) } catch { return { error: 'invalid JSON' } }
  if (!raw || typeof raw !== 'object') return { error: 'invalid JSON' }
  const ts = toUtc(raw.ts)
  if (!ts) return { error: 'timestamp without offset' }

  const status = Number.isInteger(raw.status) ? raw.status : Number(raw.status) || null
  // life signal of the proxy (host timer seclog-proxy-heartbeat, every 60 min): liveness only - no
  // request statistics, no event. nginx answers 204 only to private source addresses, others get 444.
  if (raw.uri === HEARTBEAT_URI && status === 204) return { heartbeat: true }
  const { path: rawPath, has_query } = splitUri(raw.uri)
  const stats = { ts, vhost: raw.vhost || '-', status, src_ip: raw.src_ip || null }

  const hit = classifyRequest({ path: rawPath || '', status, limit_req: raw.limit_req }, ctx.rules?.scannerPaths)
  if (!hit) return { stats }

  return {
    stats,
    event: {
      v: 1, ts,
      source: 'proxy', host: ctx.host, app: 'proxy',
      event: hit.event, severity: DEFAULT_SEVERITY[hit.event] || 'low',
      src_ip: raw.src_ip || null,
      vhost: cut(raw.vhost || null, LIMITS.field),
      method: cut(raw.method || null, 16),
      path: redactPath(rawPath, ctx.rules?.redactPaths),
      status,
      ua: cut(raw.ua || '', LIMITS.ua),
      request_id: raw.request_id || null,
      tags: hit.tags || [],
      data: {
        has_query,
        rt: raw.rt ?? null,
        upstream_status: raw.upstream_status || null,
        limit_req: raw.limit_req || null,
        tls: raw.tls || null,
      },
    },
  }
}

module.exports = { normalizeNginxJson, classifyRequest }

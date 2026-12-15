'use strict'

const path = require('path')
const { openDb, transaction } = require('./db')
const { RulesStore } = require('./rules/loader')
const { Enricher } = require('./enrich')
const { NORMALIZERS } = require('./normalizers')
const { Collector } = require('./collector')
const { InputManager, loadInputs } = require('./inputs/manager')
const { readF2bStatus, diffBans } = require('./f2bStatus')
const { Maintenance } = require('./maintenance')
const { createApi } = require('./api')
const { AlertSettings } = require('./alertSettings')
const { Notifier } = require('./notifier')
const { sendMail } = require('./mailer')

const env = process.env
const PORT = parseInt(env.PORT || '3002', 10)
const TOKEN = env.SECLOG_API_TOKEN
const CONFIG_DIR = env.SECLOG_CONFIG_DIR || '/app/config/seclog'
const STATE_DIR = env.SECLOG_STATE_DIR || '/app/state'
const F2B_STATUS = env.SECLOG_F2B_STATUS || '/logs/seclog/host/f2b-status.json'

if (!TOKEN || TOKEN.length < 16) {
  console.error('ERROR: SECLOG_API_TOKEN is missing or too short (create one with: openssl rand -hex 32)')
  process.exit(1)
}

let db
try {
  db = openDb(path.join(STATE_DIR, 'security.db'))
} catch (err) {
  console.error(`ERROR: cannot open ${path.join(STATE_DIR, 'security.db')}: ${err.message}`)
  console.error(`  The state directory (config/seclog-state on the host) must be writable for uid ${process.getuid()}.`)
  console.error(`  Fix on the host: sudo chown -R ${process.getuid()}:${process.getgid()} config/seclog-state`)
  process.exit(1)
}
const enricher = Enricher.fromEnv(env)
const rescoped = enricher.rescope(db)
if (rescoped) console.log(`[seclog] ip_scope of ${rescoped} stored events updated (router / docker / local-only addresses)`)
let collector
const rulesStore = new RulesStore(path.join(CONFIG_DIR, 'security-rules.yml'), {
  onLoad: () => {
    console.log('[seclog] rules loaded')
    if (collector) console.log(`[seclog] threshold counters rebuilt from ${collector.replay()} events`)
  },
  onError: msg => {
    console.error(`[seclog] ${msg}`)
    if (collector) transaction(db, () => collector.internalEvent('seclog.error', 'medium', msg, { component: 'rules' }))
  },
})
rulesStore.reload()
if (!rulesStore.rules) {
  console.error('ERROR: no valid rules - seclog does not start without them')
  process.exit(1)
}

collector = new Collector({ db, rulesStore, enricher, normalizers: NORMALIZERS, host: env.SECLOG_HOST_NAME || 'srv41' })
console.log(`[seclog] threshold counters rebuilt from ${collector.replay()} events`)

const inputs = new InputManager({ db, collector, inputs: loadInputs(path.join(CONFIG_DIR, 'inputs.yml'), NORMALIZERS) })
const maintenance = new Maintenance({
  db, backupDir: path.join(STATE_DIR, 'backup'),
  retention: {
    events: Number(env.SECLOG_RETENTION_EVENTS_DAYS) || 90,
    stats: Number(env.SECLOG_RETENTION_STATS_DAYS) || 365,
    alerts: Number(env.SECLOG_RETENTION_ALERTS_DAYS) || 365,
  },
})

const settings = new AlertSettings(db, env)
const notifier = new Notifier({ db, settings, collector, inputs, rulesStore, send: mail => sendMail(mail, env) })
if (settings.mailEnabled) console.log(`[seclog] mail alerting to ${settings.env.recipients.length} recipient(s), links to ${settings.env.dashboard_url || '(SEC_DASHBOARD_URL not set)'}`)
else console.log('[seclog] mail alerting off (SMTP_HOST and SEC_ALERT_EMAIL / TWO_FA_EMAIL needed)')

enricher.start(undefined, { initial: false })
rulesStore.start()
// read the logs only once the own WAN ip is known (or the lookup timed out)
enricher.ready(5000).then(wanIp => {
  const fixed = enricher.rescopeWanIp(db)
  if (fixed) console.log(`[seclog] ${fixed} event(s) of the own WAN ip / IPv6 prefix set to router/lan`)
  if (enricher.wanHost && !wanIp) console.error('[seclog] own WAN ip not known yet - it is not marked as router until the next lookup')
  inputs.start()
  for (const s of inputs.sources()) console.log(`  input ${s.path} (${s.normalizer}, ${s.app}): ${s.present ? `present, ${s.lines} lines read` : 'not found (yet)'}`)
})

// every minute: absence rules, fail2ban bans, counter cleanup, maintenance
function minutely() {
  try {
    transaction(db, () => {
      collector.checkSources(inputs.lastSeen())
      diffBans(db, readF2bStatus(F2B_STATUS), collector)
    })
    collector.detector.prune(rulesStore.rules)
    collector.sequences.prune(rulesStore.rules)
    maintenance.tick()
  } catch (err) {
    console.error(`[seclog] scheduler: ${err.message}`)
  }
}
setTimeout(minutely, 15 * 1000)
setInterval(minutely, 60 * 1000)
// mail decisions, retries, storm mail, digest (a new high alert is mailed within ~15 s)
setInterval(() => notifier.tick(), 15 * 1000)

const app = createApi({ token: TOKEN, db, inputs, rulesStore, enricher, f2bPath: F2B_STATUS, settings, notifier, collector })
app.listen(PORT, () => {
  console.log(`seclog listening on port ${PORT}`)
})

function shutdown() {
  inputs.stop()
  db.close()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)

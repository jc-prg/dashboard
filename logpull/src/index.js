'use strict'

const fs = require('fs')
const path = require('path')
const { Puller } = require('./puller')

const env = process.env
const OUT_DIR = env.LOGPULL_OUT_DIR || '/out'
const STATE_DIR = env.LOGPULL_STATE_DIR || '/state'
const APP = env.LOGPULL_APP || 'nextcloud-remote'
const INTERVAL_MS = Math.max(10, Number(env.LOGPULL_INTERVAL_SEC) || 60) * 1000

// docker healthcheck: healthy when not configured or the last successful cycle is recent
if (process.argv[2] === 'health') {
  if (!env.LOGPULL_URL) process.exit(0)
  try {
    const { last_ok } = JSON.parse(fs.readFileSync(path.join(STATE_DIR, `${APP}.json`), 'utf8'))
    process.exit(last_ok && Date.now() - Date.parse(last_ok) < Math.max(15 * 60 * 1000, 3 * INTERVAL_MS) ? 0 : 1)
  } catch {
    process.exit(1)
  }
}

if (!env.LOGPULL_URL || !env.LOGPULL_TOKEN) {
  // not configured: stay idle instead of exiting (restart: always would loop)
  console.log('[logpull] LOGPULL_URL / LOGPULL_TOKEN not set - nothing to pull, idle')
  setInterval(() => {}, 1 << 30)
} else {
  const url = new URL(env.LOGPULL_URL)
  if (url.protocol !== 'https:' && env.LOGPULL_ALLOW_HTTP !== '1') {
    console.error('[logpull] LOGPULL_URL must use https (LOGPULL_ALLOW_HTTP=1 only for local tests)')
    process.exit(1)
  }
  const puller = new Puller({
    url: url.toString(),
    token: env.LOGPULL_TOKEN,
    app: APP,
    files: (env.LOGPULL_FILES || 'nextcloud,audit').split(',').map(s => s.trim()).filter(Boolean),
    outDir: OUT_DIR,
    stateDir: STATE_DIR,
    startAt: env.LOGPULL_START_AT === 'end' ? 'end' : 'start',
    maxBytes: (Number(env.LOGPULL_MAX_MB) || 20) * 1024 * 1024,
  })
  console.log(`[logpull] pulling ${puller.files.join(', ')} from ${url.host} every ${INTERVAL_MS / 1000}s into ${puller.dir}`)

  let stopped = false
  const loop = async () => {
    while (!stopped) {
      try { await puller.cycle() } catch (err) { console.error(`[logpull] cycle failed: ${err.message}`) }
      await new Promise(r => { const t = setTimeout(r, INTERVAL_MS); if (stopped) clearTimeout(t) })
    }
  }
  loop()
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { stopped = true; process.exit(0) })
}

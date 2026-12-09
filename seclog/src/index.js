'use strict'

const { Tail } = require('./tail')
const { ProxyLog } = require('./proxyLog')
const { createServer } = require('./server')

const PORT = parseInt(process.env.PORT || '3002', 10)
const TOKEN = process.env.SECLOG_API_TOKEN
const PROXY_LOG = process.env.SECLOG_PROXY_LOG || '/logs/proxy/access.json'
const F2B_STATUS = process.env.SECLOG_F2B_STATUS || '/logs/host/f2b-status.json'
const BUFFER = parseInt(process.env.SECLOG_RAW_BUFFER || '1000', 10)

if (!TOKEN || TOKEN.length < 16) {
  console.error('ERROR: SECLOG_API_TOKEN is missing or too short (create one with: openssl rand -hex 32)')
  process.exit(1)
}

const proxyLog = new ProxyLog({ size: BUFFER })
let lastError = null
const proxyTail = new Tail(PROXY_LOG, {
  onLine: line => proxyLog.addLine(line),
  onError: err => {
    if (err.message !== lastError) console.error(`[seclog] ${PROXY_LOG}: ${err.message}`)
    lastError = err.message
  },
}).start()

const app = createServer({ token: TOKEN, proxyLog, proxyTail, proxyPath: PROXY_LOG, f2bPath: F2B_STATUS })
app.listen(PORT, () => {
  console.log(`seclog listening on port ${PORT}`)
  console.log(`proxy log: ${PROXY_LOG} (${proxyTail.status.present ? 'present' : 'not found yet'})`)
  console.log(`fail2ban status: ${F2B_STATUS}`)
})

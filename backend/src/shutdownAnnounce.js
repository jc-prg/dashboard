'use strict'

// Announced shutdown of servers powered by a zigbee plug (Linux/GNOME and macOS): the script
// shutdown/announce.sh is sent over SSH on every run (`sh -s`), nothing is installed on the server
// except the sudoers rule from shutdown/install-<os>.sh (download on the Switch sheet).

const fs = require('fs')
const path = require('path')
const { runSshCommand } = require('./ssh')

const DIR = path.join(__dirname, 'shutdown')
const SCRIPT = fs.readFileSync(path.join(DIR, 'announce.sh'), 'utf8')

const WARNING_MINUTES = [1, 2, 3, 4, 5]
const DEFAULT_WARNING_MINUTES = 1
const TEST_SECONDS = 15
const EXIT_CANCELLED = 3
const SETUP_OS = ['linux', 'macos']

function supportsAnnouncement(os) {
  return SETUP_OS.includes(os || 'linux')
}

// Lead time of the item's power switch in minutes (1–5)
function warningMinutes(item) {
  const m = item?.power_switch?.shutdown_warning
  return WARNING_MINUTES.includes(m) ? m : DEFAULT_WARNING_MINUTES
}

// Status lines of the script ("gui: …") → { users, gui: [..], console, result }
function parseStatus(stdout) {
  const status = { users: null, gui: [], console: null, result: null }
  for (const line of String(stdout || '').split('\n')) {
    const m = line.match(/^(users|gui|console|result): (.*)$/)
    if (!m) continue
    if (m[1] === 'gui') status.gui.push(m[2].trim())
    else status[m[1]] = m[2].trim()
  }
  return status
}

// Short summary for job output / audit log, e.g. "desktop: dialog shown (jean); terminals: announced"
function describeStatus(status) {
  if (status.users === 'none') return 'nobody logged in'
  const parts = []
  if (status.gui.length) parts.push(`desktop: ${status.gui.join(', ')}`)
  if (status.console) parts.push(`terminals: ${status.console}`)
  return parts.join('; ')
}

// Who cancelled: "desktop" | "terminal" (from "result: cancelled (desktop)")
function cancelledBy(status) {
  return status.result?.match(/^cancelled \((\w+)\)/)?.[1] || 'on the server'
}

// Runs the announcement over SSH; resolves with the runSshCommand result plus the parsed status.
// test: same announcement for TEST_SECONDS, never shuts down.
async function runAnnouncement(mgmt, seconds, { test = false } = {}) {
  const secs = test ? TEST_SECONDS : Math.max(1, Math.round(seconds))
  const r = await runSshCommand({
    host: mgmt.host, port: mgmt.port || 22, user: mgmt.user, keyPath: mgmt.ssh_key,
    command: `sh -s -- ${secs}${test ? ' test' : ''}`,
    stdin: SCRIPT,
    timeoutMs: 8000,
    commandTimeoutMs: secs * 1000 + 60000,
  })
  return { ...r, status: parseStatus(r.stdout) }
}

// install.sh / uninstall.sh for the given OS (download on the Switch sheet), null for unknown ones
const SETUP_KINDS = ['install', 'uninstall']
function setupScript(os, kind = 'install') {
  if (!SETUP_OS.includes(os) || !SETUP_KINDS.includes(kind)) return null
  return fs.readFileSync(path.join(DIR, `${kind}-${os}.sh`), 'utf8')
}

module.exports = {
  WARNING_MINUTES, DEFAULT_WARNING_MINUTES, TEST_SECONDS, EXIT_CANCELLED, SCRIPT,
  supportsAnnouncement, warningMinutes, parseStatus, describeStatus, cancelledBy, runAnnouncement, setupScript, SETUP_KINDS,
}

'use strict'

const fs = require('fs')
const path = require('path')
const { getSetting, setSetting } = require('./db')

// Daily at 03:30 (container TZ): retention, backup (7 generations), VACUUM on Sundays.
class Maintenance {
  constructor({ db, backupDir, retention = {}, at = '03:30', now = () => new Date(), log = console }) {
    this.db = db
    this.backupDir = backupDir
    this.retention = { events: 90, stats: 365, alerts: 365, ...retention }
    this.at = at
    this.now = now
    this.log = log
  }

  due() {
    const now = this.now()
    const [h, m] = this.at.split(':').map(Number)
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    if (now.getHours() * 60 + now.getMinutes() < h * 60 + m) return null
    return getSetting(this.db, 'maintenance_last') === today ? null : today
  }

  tick() {
    const today = this.due()
    if (!today) return false
    try {
      this.run(today)
    } catch (err) {
      this.log.error(`[seclog] maintenance failed: ${err.message}`)
    }
    setSetting(this.db, 'maintenance_last', today)
    return true
  }

  run(today) {
    const days = d => new Date(this.now().getTime() - d * 86400e3).toISOString()
    const ev = this.db.prepare('DELETE FROM events WHERE ts < ?').run(days(this.retention.events)).changes
    const st = this.db.prepare('DELETE FROM stats_hourly WHERE hour < ?').run(days(this.retention.stats)).changes
    const al = this.db.prepare("DELETE FROM alerts WHERE status != 'open' AND last_ts < ?").run(days(this.retention.alerts)).changes
    this.log.log(`[seclog] retention: ${ev} events, ${st} stats rows, ${al} alerts removed`)
    if (this.now().getDay() === 0) this.db.exec('VACUUM')
    this.backup(today)
  }

  backup(today) {
    if (!this.backupDir) return
    fs.mkdirSync(this.backupDir, { recursive: true })
    const target = path.join(this.backupDir, `security-${today}.db`)
    fs.rmSync(target, { force: true })
    this.db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`)
    const old = fs.readdirSync(this.backupDir).filter(f => /^security-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().slice(0, -7)
    for (const f of old) fs.rmSync(path.join(this.backupDir, f), { force: true })
  }
}

module.exports = { Maintenance }

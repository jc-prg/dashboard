'use strict'

const request = require('supertest')
const { openDb, transaction } = require('../db')
const { raiseAlert } = require('../alerts')
const { compileRules } = require('../rules/loader')
const { Enricher } = require('../enrich')
const { NORMALIZERS } = require('../normalizers')
const { Collector } = require('../collector')
const { createApi } = require('../api')
const { AlertSettings, inQuietHours, parseQuietHours } = require('../alertSettings')
const { Notifier, decide } = require('../notifier')
const { immediateMail, digestMail, stormMail } = require('../mailText')

const TZ = 'Europe/Berlin'
const ENV = { SMTP_HOST: 'smtp.test', SEC_ALERT_EMAIL: 'alerts@example.com', SEC_DASHBOARD_URL: 'https://ctrl.example.com/' }
const at = s => Date.parse(s)

function setup({ env = ENV, start = '2026-12-09T12:00:00Z', fail = false } = {}) {
  const clock = { t: at(start) }
  const now = () => clock.t
  const db = openDb(':memory:')
  const rulesStore = {
    rules: compileRules({ version: 1, detect: [{ id: 'bf', type: 'threshold', match: { event: 'auth.failed' }, group_by: ['src_ip'],
      threshold: { count: 2, window: '5m' }, severity: 'medium', summary: 'Fehlanmeldungen ({{apps}})', title: '{{count}} from {{src_ip}}' }] }),
    error: null, summary: () => ({}),
  }
  const collector = new Collector({ db, rulesStore, enricher: Enricher.fromEnv({}), normalizers: NORMALIZERS, now })
  const settings = new AlertSettings(db, env)
  const mails = []
  const send = jest.fn(async mail => {
    if (fail) throw new Error('535 authentication failed')
    mails.push(mail)
  })
  const inputs = { sources: () => [] }
  const notifier = new Notifier({ db, settings, collector, inputs, rulesStore, send, now, tz: TZ, log: { error: () => {} } })
  let n = 0
  const alert = (severity, o = {}) => transaction(db, () => raiseAlert(db, {
    ruleId: o.rule || 'bf', groupKey: o.group || `203.0.113.${++n}`, severity,
    title: `12 Fehlanmeldungen von 203.0.113.${n} (admin@todo /api/login)`, summary: 'Fehlanmeldungen über Schwelle (todo)',
    ts: new Date(clock.t).toISOString(), count: 12,
  })).id
  const state = id => db.prepare('SELECT * FROM alerts WHERE id = ?').get(id)
  return { clock, db, settings, notifier, mails, send, alert, state, collector, rulesStore }
}

describe('decide', () => {
  const settings = { min_severity: 'medium', immediate_severity: 'high' }
  const a = (severity, status = 'open') => ({ severity, status })
  it.each([
    [a('low'), {}, 'suppressed'],
    [a('medium'), {}, 'digest'],
    [a('high'), {}, 'send'],
    [a('high', 'acked'), {}, 'suppressed'],
    [a('high'), { quiet: true }, 'quiet'],
    [a('critical'), { quiet: true }, 'send'],
    [a('high'), { cooldownHit: true }, 'cooldown'],
    [a('high'), { hourLimitHit: true }, 'storm'],
    [a('low'), { override: { mode: 'immediate' } }, 'send'],
    [a('critical'), { override: { mode: 'never' } }, 'suppressed'],
    [a('medium'), { override: { mode: 'default', severity: 'high' } }, 'send'],
  ])('%j %j -> %s', (alert, ctx, expected) => {
    expect(decide({ alert, settings, ...ctx })).toBe(expected)
  })
})

describe('quiet hours', () => {
  it('parses and wraps around midnight', () => {
    expect(parseQuietHours('22:00-07:00')).toEqual({ start: 1320, end: 420 })
    expect(parseQuietHours('7-8')).toBeNull()
    expect(inQuietHours('22:00-07:00', 23 * 60)).toBe(true)
    expect(inQuietHours('22:00-07:00', 6 * 60 + 59)).toBe(true)
    expect(inQuietHours('22:00-07:00', 7 * 60)).toBe(false)
    expect(inQuietHours('12:00-13:00', 12 * 60 + 30)).toBe(true)
    expect(inQuietHours('', 0)).toBe(false)
  })
})

describe('mail texts contain no ip, user or path', () => {
  const leaky = {
    id: 7, severity: 'high', rule_id: 'bf', count: 12, first_ts: '2026-12-09T13:03:00Z', last_ts: '2026-12-09T13:20:00Z',
    title: '12 Fehlanmeldungen von 203.0.113.7 admin@todo /api/login', group_key: '203.0.113.7',
    summary: 'Fehlanmeldungen über Schwelle (todo) von 203.0.113.7 und 2001:db8::1', event_ids: '[1,2]', note: 'admin /api/login',
  }
  const ctx = { baseUrl: 'https://ctrl.example.com', tz: TZ }
  const all = () => [
    immediateMail(leaky, ctx), immediateMail(leaky, { ...ctx, test: true }),
    stormMail({ count: 14, since: '2026-12-09T13:10:00Z', until: '2026-12-09T14:10:00Z', maxSeverity: 'high' }, ctx),
    digestMail({ now: at('2026-12-10T06:30:00Z'), openAlerts: [leaky], newAlerts: 3, counts: { low: 5 }, bans: 2, sourceProblems: 1,
      settingsChanged: true, mailFailures: 1 }, ctx),
  ]

  it.each(['203.0.113', '2001:db8', 'admin', '/api/login', 'event_ids'])('%s', secret => {
    for (const m of all()) {
      expect(m.subject).not.toContain(secret)
      expect(m.text).not.toContain(secret)
    }
  })

  it('immediate mail: format of concept 05 with the deep link', () => {
    const m = immediateMail(leaky, ctx)
    expect(m.subject).toBe('[SEC][HIGH] Fehlanmeldungen über Schwelle (todo) von [ip] und [ip]')
    expect(m.text).toContain('Regel:       bf')
    expect(m.text).toContain('Zeitraum:    09.12.2026 14:03 – 14:20 (12 Treffer)')
    expect(m.text).toContain('https://ctrl.example.com/#security/alert/7')
  })

  it('digest: open alerts with summary, counts, notes', () => {
    const m = all()[3]
    expect(m.subject).toBe('[SEC] Tagesbericht 10.12.2026 – 1 offener Alert')
    expect(m.text).toMatch(/HIGH +Fehlanmeldungen über Schwelle/)
    expect(m.text).toContain('fail2ban: 2 Sperren')
    expect(m.text).toContain('1 Quelle ohne Daten')
    expect(m.text).toContain('Alarm-Einstellungen wurden geändert')
    expect(digestMail({ now: at('2026-12-10T06:30:00Z'), openAlerts: [], newAlerts: 0, counts: {}, bans: 0, sourceProblems: 0 }, ctx).subject)
      .toBe('[SEC] Tagesbericht 10.12.2026 – alles ruhig')
  })
})

describe('Notifier', () => {
  it('a high alert is mailed on the next tick, a medium one waits for the digest, low is suppressed', async () => {
    const { notifier, alert, state, mails } = setup()
    const high = alert('high')
    const medium = alert('medium')
    const low = alert('low')
    await notifier.tick()
    expect(state(high)).toMatchObject({ mail_state: 'sent', mail_attempts: 1 })
    expect(state(medium).mail_state).toBe('digest')
    expect(state(low).mail_state).toBe('suppressed')
    expect(mails).toHaveLength(1)
    expect(mails[0]).toMatchObject({ to: 'alerts@example.com', subject: '[SEC][HIGH] Fehlanmeldungen über Schwelle (todo)' })
    expect(mails[0].text).toContain(`https://ctrl.example.com/#security/alert/${high}`)
  })

  it('the medium alert appears in the digest the next morning, not before', async () => {
    const { clock, notifier, alert, state, mails } = setup({ start: '2026-12-09T05:00:00Z' })   // 06:00 local
    await notifier.tick()                                       // first start before 07:30: digest today
    const medium = alert('medium')
    await notifier.tick()
    expect(mails).toHaveLength(0)
    clock.t = at('2026-12-09T06:30:00Z')                        // 07:30 local
    await notifier.tick()
    expect(mails).toHaveLength(1)
    expect(mails[0].subject).toBe('[SEC] Tagesbericht 09.12.2026 – 1 offener Alert')
    expect(state(medium).mail_state).toBe('digested')
    clock.t = at('2026-12-09T10:00:00Z')
    await notifier.tick()
    expect(mails).toHaveLength(1)                               // once per day
    clock.t = at('2026-12-10T06:30:00Z')
    await notifier.tick()
    expect(mails).toHaveLength(2)
  })

  it('no digest on the first start after the digest time; "Alles ruhig" can be switched off', async () => {
    const { clock, notifier, mails, settings } = setup({ start: '2026-12-09T09:00:00Z' })
    await notifier.tick()
    expect(mails).toHaveLength(0)
    settings.update({ values: { digest_empty: false } })
    clock.t = at('2026-12-10T06:30:00Z')
    await notifier.tick()
    expect(mails).toHaveLength(0)
  })

  it('the digest can be switched off and on again; it needs a time while on', async () => {
    const { clock, notifier, mails, settings } = setup({ start: '2026-12-09T05:00:00Z' })   // 06:00 local
    expect(settings.values().digest_enabled).toBe(true)
    await notifier.tick()
    expect(settings.update({ values: { digest_enabled: false } }).changes).toEqual(['digest_enabled: true → false'])
    clock.t = at('2026-12-09T06:45:00Z')                      // 07:45 local, after the digest time
    await notifier.tick()
    expect(mails).toHaveLength(0)
    settings.update({ values: { digest_enabled: true } })
    await notifier.tick()
    expect(mails.map(m => m.subject)).toEqual([expect.stringMatching(/digest|ruhig/i)])

    expect(settings.update({ values: { digest_enabled: true, digest_time: '' } }).errors)
      .toEqual({ digest_time: 'a time is needed while the digest is on' })
    // an empty time alone switches it off, like before the switch existed
    settings.update({ values: { digest_time: '' } })
    expect(settings.values()).toMatchObject({ digest_enabled: false, digest_time: '' })
  })

  it('an empty SEC_DIGEST_TIME or SEC_DIGEST_ENABLED=false switch the digest off by default', () => {
    const { fromEnv } = require('../alertSettings')
    expect(fromEnv({}).defaults).toMatchObject({ digest_enabled: true, digest_time: '07:30' })
    expect(fromEnv({ SEC_DIGEST_TIME: '' }).defaults.digest_enabled).toBe(false)
    expect(fromEnv({ SEC_DIGEST_ENABLED: 'false' }).defaults).toMatchObject({ digest_enabled: false, digest_time: '07:30' })
  })

  it('quiet hours: high waits until they end, critical comes at once', async () => {
    const { clock, notifier, alert, state, mails, settings } = setup({ start: '2026-12-09T22:00:00Z' })   // 23:00 local
    settings.update({ values: { quiet_hours: '22:00-07:00', digest_time: '' } })
    const high = alert('high')
    const critical = alert('critical')
    await notifier.tick()
    expect(state(high).mail_state).toBe('quiet')
    expect(state(critical).mail_state).toBe('sent')
    clock.t = at('2026-12-10T06:00:00Z')                        // 07:00 local
    await notifier.tick()
    expect(state(high).mail_state).toBe('sent')
    expect(mails).toHaveLength(2)
  })

  it('50 alerts in 10 minutes: at most 10 single mails plus one storm mail', async () => {
    const { clock, notifier, alert, mails } = setup()
    for (let i = 0; i < 50; i++) {
      alert('high')
      clock.t += 12 * 1000
      await notifier.tick()
    }
    clock.t += 5 * 60e3
    await notifier.tick()
    const single = mails.filter(m => /alert\/\d+/.test(m.text))
    const storm = mails.filter(m => /weitere Alerts/.test(m.subject))
    expect(single).toHaveLength(10)
    expect(storm).toHaveLength(1)
    // sent 2 min after the limit was reached, with the alerts collected until then (12 s apart -> 11)
    expect(storm[0].subject).toBe('[SEC][HIGH] 11 weitere Alerts in der letzten Stunde')
  })

  it('cooldown: the same rule+group is mailed once per cooldown', async () => {
    const { notifier, alert, state, db } = setup()
    const first = alert('high', { group: 'x' })
    await notifier.tick()
    db.prepare("UPDATE alerts SET status = 'resolved' WHERE id = ?").run(first)
    const second = alert('high', { group: 'x' })
    await notifier.tick()
    expect(state(second).mail_state).toBe('cooldown')
  })

  it('wrong SMTP data: mail_state failed, status failing, retries after 5/15/60 min, then seclog.error', async () => {
    const { clock, notifier, alert, state, send, db } = setup({ fail: true })
    const id = alert('high')
    await notifier.tick()
    expect(state(id)).toMatchObject({ mail_state: 'failed', mail_attempts: 1, mail_error: '535 authentication failed' })
    expect(notifier.status()).toMatchObject({ state: 'failing', last_error: '535 authentication failed' })
    for (const min of [5, 15, 60]) {
      clock.t += min * 60e3
      await notifier.tick()
    }
    expect(send).toHaveBeenCalledTimes(4)
    expect(state(id)).toMatchObject({ mail_state: 'failed', mail_attempts: 4, mail_next_at: null })
    expect(db.prepare("SELECT msg FROM events WHERE event = 'seclog.error'").get().msg).toMatch(/nach 4 Versuchen/)
  })

  it('an escalated digest alert is decided again', async () => {
    const { notifier, alert, state } = setup()
    const id = alert('medium', { group: 'g' })
    await notifier.tick()
    expect(state(id).mail_state).toBe('digest')
    alert('high', { group: 'g' })
    expect(state(id).mail_state).toBe('pending')
    await notifier.tick()
    expect(state(id).mail_state).toBe('sent')
  })

  it('without SMTP configuration nothing is sent and alerts are marked off', async () => {
    const { notifier, alert, state, send } = setup({ env: { SEC_ALERT_EMAIL: 'a@example.com' } })
    const id = alert('critical')
    await notifier.tick()
    expect(state(id).mail_state).toBe('off')
    expect(send).not.toHaveBeenCalled()
    expect(await notifier.testAlert('high', 'jean')).toMatchObject({ code: 400 })
  })
})

describe('settings API', () => {
  function api(o) {
    const s = setup(o)
    const app = createApi({ token: 'test-token-0123456789', db: s.db, inputs: { sources: () => [] }, rulesStore: s.rulesStore,
      enricher: Enricher.fromEnv({}), f2bPath: '/nonexistent', settings: s.settings, notifier: s.notifier, collector: s.collector, now: () => s.clock.t })
    return { ...s, app }
  }
  const auth = { Authorization: 'Bearer test-token-0123456789', 'X-Acting-User': 'jean' }

  it('GET shows the recipient and defaults, PUT changes values but never the recipient', async () => {
    const { app, db } = api()
    const get = await request(app).get('/settings').set(auth).expect(200)
    expect(get.body).toMatchObject({ recipients: ['alerts@example.com'], dashboard_url: 'https://ctrl.example.com', mail_enabled: true,
      values: { min_severity: 'medium', immediate_severity: 'high', digest_time: '07:30', cooldown_min: 60, max_per_hour: 10 } })
    expect(get.body.rules.map(r => r.id)).toEqual(['bf'])

    const put = await request(app).put('/settings').set(auth).send({
      recipients: ['evil@example.com'], dashboard_url: 'https://evil.example.com',
      values: { cooldown_min: 30, recipients: 'evil@example.com' }, rule_overrides: { bf: { mode: 'never' } },
    }).expect(200)
    expect(put.body.recipients).toEqual(['alerts@example.com'])
    expect(put.body.dashboard_url).toBe('https://ctrl.example.com')
    expect(put.body.values.cooldown_min).toBe(30)
    expect(put.body.rule_overrides).toEqual({ bf: { mode: 'never' } })
    const ev = db.prepare("SELECT * FROM events WHERE event = 'admin.change'").get()
    expect(ev).toMatchObject({ app: 'seclog', user: 'jean' })
    expect(ev.msg).toMatch(/cooldown_min: 60 → 30/)
  })

  it('rejects invalid values and unknown rules', async () => {
    const { app } = api()
    const r = await request(app).put('/settings').set(auth).send({ values: { min_severity: 'huge', quiet_hours: '22-7' }, rule_overrides: { nope: { mode: 'never' } } }).expect(400)
    expect(Object.keys(r.body.fields).sort()).toEqual(['min_severity', 'quiet_hours', 'rule:nope'])
  })

  it('POST /test-alert creates an alert and mails it at once; GET /alerts reports the mail state', async () => {
    const { app, mails, state } = api()
    const r = await request(app).post('/test-alert').set(auth).send({ severity: 'high' }).expect(200)
    expect(r.body).toMatchObject({ sent: true, error: null })
    expect(state(r.body.alert_id)).toMatchObject({ rule_id: 'test-alert', mail_state: 'sent' })
    expect(mails[0].subject).toBe('[SEC][HIGH][TEST] Test-Alert aus den Einstellungen')
    expect(mails[0].text).toContain(`#security/alert/${r.body.alert_id}`)
    const list = await request(app).get('/alerts').set(auth).expect(200)
    expect(list.body.mail).toEqual({ state: 'ok', last_error_at: null })
  })

  it('a failing test mail is reported and switches the header state to failing', async () => {
    const { app } = api({ fail: true })
    const r = await request(app).post('/test-alert').set(auth).send({ severity: 'high' }).expect(200)
    expect(r.body).toMatchObject({ sent: false, error: '535 authentication failed' })
    const list = await request(app).get('/alerts').set(auth).expect(200)
    expect(list.body.mail.state).toBe('failing')
  })
})

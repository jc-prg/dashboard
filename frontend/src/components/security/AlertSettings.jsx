import { useEffect, useState } from 'react'
import { useSecurityGet, securityPost, securityPut } from '../../hooks/useSecurity'
import { SEVERITIES, SeverityBadge, formatTime, ago, Empty } from './format'
import AlertHookKeys from './AlertHookKeys'

const input = 'text-sm px-2 py-1 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-white'
const FIELDS = ['min_severity', 'immediate_severity', 'digest_enabled', 'digest_time', 'digest_empty', 'quiet_hours', 'cooldown_min', 'max_per_hour']
// Switching the digest on keeps the chosen time (07:30 if there is none)
const digestOn = f => ({ digest_enabled: true, digest_time: f.digest_time || '07:30' })
const PROFILES = {
  'Calm (recommended)': f => ({ min_severity: 'medium', immediate_severity: 'high', ...digestOn(f), quiet_hours: '22:00-07:00' }),
  Watchful: f => ({ min_severity: 'low', immediate_severity: 'medium', ...digestOn(f), quiet_hours: '' }),
  'Emergencies only': () => ({ min_severity: 'high', immediate_severity: 'high', digest_enabled: false, quiet_hours: '' }),
}

function Switch({ id, label, checked, onChange }) {
  return (
    <button id={id} type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full align-middle transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${checked ? 'bg-blue-600' : 'bg-gray-300 dark:bg-gray-600'}`}>
      <span className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-4' : 'translate-x-0.5'}`} />
    </button>
  )
}

function Row({ label, hint, error, children }) {
  return (
    <label className="grid sm:grid-cols-[14rem_1fr] gap-x-4 gap-y-1 items-start py-2 border-b border-gray-100 dark:border-gray-700/60">
      <span className="text-sm text-gray-700 dark:text-gray-300 pt-1">{label}</span>
      <span>
        {children}
        {hint && <span className="block text-xs text-gray-400 mt-0.5">{hint}</span>}
        {error && <span className="block text-xs text-red-600 dark:text-red-400 mt-0.5">{error}</span>}
      </span>
    </label>
  )
}

function MailStatus({ data }) {
  const s = data.mail_status
  if (!data.mail_enabled) {
    return (
      <p className="text-sm text-orange-700 dark:text-orange-300">
        Mail alerting is off: {data.smtp_configured ? 'no recipient (SEC_ALERT_EMAIL / TWO_FA_EMAIL)' : 'SMTP_HOST is not set'} in the dashboard .env.
      </p>
    )
  }
  if (s?.state === 'failing') {
    return (
      <p className="text-sm text-red-600 dark:text-red-400">
        ⚠ Mail delivery failing since {formatTime(s.last_error_at, { seconds: false })}: <code className="text-xs">{s.last_error}</code>
        {s.last_ok_at && <span className="text-gray-500"> · last success {ago(s.last_ok_at)}</span>}
      </p>
    )
  }
  return (
    <p className="text-sm text-gray-600 dark:text-gray-300">
      {s?.state === 'ok' ? <>✔ Mail delivery ok (last mail {ago(s.last_ok_at)})</> : 'No mail sent yet – use the test button.'}
    </p>
  )
}

// Mail alerting settings (concept 05): thresholds, digest, quiet hours, storm protection, per-rule
// overrides, test mail. The recipient is shown but can only be changed in the .env.
export default function AlertSettings({ token, onAlert }) {
  const { data, error, loading, reload } = useSecurityGet(token, '/settings')
  const [form, setForm] = useState(null)
  const [rules, setRules] = useState({})
  const [fieldErrors, setFieldErrors] = useState({})
  const [message, setMessage] = useState(null)
  const [busy, setBusy] = useState(false)
  const [testSeverity, setTestSeverity] = useState('high')
  const [test, setTest] = useState(null)

  useEffect(() => {
    if (data?.values) {
      setForm(data.values)
      setRules(data.rule_overrides || {})
    }
  }, [data])

  if (loading && !data) return <Empty>Loading…</Empty>
  if (error) return <p className="p-4 text-sm text-red-600">Error: {error}</p>
  if (!data || data.available === false || !form) return null

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }))
  const setRule = (id, k, v) => setRules(r => ({ ...r, [id]: { mode: 'default', ...r[id], [k]: v } }))
  const dirty = FIELDS.some(k => form[k] !== data.values[k]) || JSON.stringify(normalize(rules)) !== JSON.stringify(normalize(data.rule_overrides || {}))

  async function save() {
    setBusy(true)
    setMessage(null)
    setFieldErrors({})
    try {
      const values = Object.fromEntries(FIELDS.map(k => [k, form[k]]))
      const ruleOverrides = Object.fromEntries(data.rules.map(r => [r.id, rules[r.id] || { mode: 'default' }]))
      const r = await securityPut(token, '/settings', { values, rule_overrides: ruleOverrides })
      setMessage(r.changes?.length ? `Saved: ${r.changes.length} change${r.changes.length === 1 ? '' : 's'} (logged as admin.change).` : 'No changes.')
      reload()
    } catch (err) {
      setFieldErrors(err.fields || {})
      setMessage(`Not saved: ${err.message}`)
    } finally {
      setBusy(false)
    }
  }

  async function sendTest() {
    setTest({ busy: true })
    try {
      const r = await securityPost(token, '/test-alert', { severity: testSeverity })
      setTest(r)
      reload()
    } catch (err) {
      setTest({ error: err.message })
    }
  }

  return (
    <div id="security-settings" className="p-4 space-y-6 max-w-4xl">
      <section id="security-settings-mail" className="space-y-2">
        <h3 className="text-sm font-semibold text-gray-900 dark:text-white">Mail delivery</h3>
        <MailStatus data={data} />
        <p className="text-sm text-gray-600 dark:text-gray-300">
          Recipient: <strong>{data.recipients.length ? data.recipients.join(', ') : '–'}</strong>
          <span className="text-xs text-gray-400"> (only changeable in the .env: SEC_ALERT_EMAIL)</span>
        </p>
        <p className="text-xs text-gray-400">{data.dashboard_url ? <>Links in the mails point to {data.dashboard_url} (SEC_DASHBOARD_URL).</> : <span className="text-orange-600 dark:text-orange-400">SEC_DASHBOARD_URL is not set in the .env – the mails contain no clickable links.</span>} Mails never contain ips, user names or paths.</p>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <select id="security-settings-test-severity-select" aria-label="Test severity" value={testSeverity} onChange={e => setTestSeverity(e.target.value)} className={input}>
            {SEVERITIES.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
          <button id="security-settings-test-mail-btn" onClick={sendTest} disabled={!data.mail_enabled || test?.busy}
            className="text-sm px-3 py-1.5 rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50">
            {test?.busy ? 'Sending…' : 'Send test mail'}
          </button>
          {test?.sent && (
            <span className="text-xs text-green-700 dark:text-green-400">
              Sent – the link opens <button id="security-settings-test-alert-link" onClick={() => onAlert(test.alert_id)} className="underline">test alert #{test.alert_id}</button>.
            </span>
          )}
          {test && test.sent === false && <span className="text-xs text-red-600">Failed: {test.error}</span>}
          {test?.error && test.sent === undefined && <span className="text-xs text-red-600">{test.error}</span>}
        </div>
      </section>

      <section id="security-settings-rules-general">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold text-gray-900 dark:text-white">When to mail</h3>
          <span id="security-settings-profiles" className="flex flex-wrap gap-1 text-xs">
            Profile:
            {Object.entries(PROFILES).map(([name, p]) => (
              <button key={name} id={`security-settings-profile-${name.replace(/\(.*\)/, '').trim().toLowerCase().replace(/\s+/g, '-')}-btn`} onClick={() => setForm(f => ({ ...f, ...p(f) }))} className="text-blue-600 dark:text-blue-400 hover:underline">{name}</button>
            ))}
          </span>
        </div>
        <Row label="Minimum severity" hint="Below: no mail, dashboard only." error={fieldErrors.min_severity}>
          <select id="security-settings-min-severity-select" aria-label="Minimum severity" value={form.min_severity} onChange={e => set('min_severity', e.target.value)} className={input}>
            {SEVERITIES.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        </Row>
        <Row label="Immediate mail from" hint="From this severity on a mail at once, below it the daily digest." error={fieldErrors.immediate_severity}>
          <select id="security-settings-immediate-severity-select" aria-label="Immediate mail from" value={form.immediate_severity} onChange={e => set('immediate_severity', e.target.value)} className={input}>
            {SEVERITIES.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        </Row>
        <Row label="Daily digest"
          hint={form.digest_enabled ? 'Local time. Alerts below “Immediate mail from” are collected for it.' : 'Off: alerts below “Immediate mail from” are not mailed, only shown in the dashboard.'}
          error={fieldErrors.digest_time || fieldErrors.digest_enabled}>
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Switch id="security-settings-digest-switch" label="Daily digest" checked={!!form.digest_enabled}
              onChange={on => setForm(f => ({ ...f, ...(on ? digestOn(f) : { digest_enabled: false }) }))} />
            <input id="security-settings-digest-time-input" aria-label="Digest time" value={form.digest_time} onChange={e => set('digest_time', e.target.value)} placeholder="07:30"
              disabled={!form.digest_enabled} className={`${input} w-24 disabled:opacity-50`} />
            <label className={`text-sm text-gray-600 dark:text-gray-300 ${form.digest_enabled ? '' : 'opacity-50'}`}>
              <input id="security-settings-digest-empty-checkbox" type="checkbox" checked={form.digest_empty} disabled={!form.digest_enabled}
                onChange={e => set('digest_empty', e.target.checked)} className="mr-1" />
              also when all is quiet (a missing digest means something is wrong)
            </label>
          </span>
          {data.digest?.sent_at && <span className="block text-xs text-gray-400 mt-0.5">Last digest {formatTime(data.digest.sent_at, { seconds: false })}</span>}
        </Row>
        <Row label="Quiet hours" hint="e.g. 22:00-07:00 – only critical alerts come at once, the rest when the quiet hours end." error={fieldErrors.quiet_hours}>
          <input id="security-settings-quiet-hours-input" aria-label="Quiet hours" value={form.quiet_hours} onChange={e => set('quiet_hours', e.target.value)} placeholder="22:00-07:00" className={`${input} w-32`} />
        </Row>
        <Row label="Cooldown (minutes)" hint="The same alert (rule + ip/user) at most once per cooldown." error={fieldErrors.cooldown_min}>
          <input id="security-settings-cooldown-input" aria-label="Cooldown" type="number" min="0" max="1440" value={form.cooldown_min} onChange={e => set('cooldown_min', Number(e.target.value))} className={`${input} w-24`} />
        </Row>
        <Row label="Max. mails per hour" hint="Storm protection: above it one summary mail, single mails pause for the rest of the hour." error={fieldErrors.max_per_hour}>
          <input id="security-settings-max-per-hour-input" aria-label="Max mails per hour" type="number" min="1" max="100" value={form.max_per_hour} onChange={e => set('max_per_hour', Number(e.target.value))} className={`${input} w-24`} />
        </Row>
      </section>

      <section id="security-settings-per-rule">
        <h3 className="text-sm font-semibold text-gray-900 dark:text-white mb-1">Per rule</h3>
        <p className="text-xs text-gray-400 mb-2">Changes only the mail decision; the alert itself keeps the severity of the rule.</p>
        <div className="text-sm">
          {data.rules.map(r => {
            const o = rules[r.id] || {}
            return (
              <div key={r.id} className="flex flex-wrap items-center gap-2 py-1.5 border-b border-gray-100 dark:border-gray-700/60">
                <span className="w-44 font-mono text-xs text-gray-800 dark:text-gray-200">{r.id}</span>
                <span className="w-20">{r.severity ? <SeverityBadge severity={r.severity} /> : <span className="text-xs text-gray-400">{r.type === 'webhook' ? 'webhook' : 'event'}</span>}</span>
                <span className="flex-1 min-w-[10rem] text-xs text-gray-500 truncate">{r.summary}{!r.active && ' (inactive until P4)'}</span>
                <select aria-label={`Mail mode ${r.id}`} value={o.mode || 'default'} onChange={e => setRule(r.id, 'mode', e.target.value)} className={`${input} text-xs`}>
                  <option value="default">by severity</option>
                  <option value="never">never mail</option>
                  <option value="immediate">always at once</option>
                </select>
                <select aria-label={`Mail severity ${r.id}`} value={o.severity || ''} onChange={e => setRule(r.id, 'severity', e.target.value)} className={`${input} text-xs`}>
                  <option value="">severity as is</option>
                  {SEVERITIES.map(s => <option key={s} value={s}>treat as {s}</option>)}
                </select>
                {fieldErrors[`rule:${r.id}`] && <span className="text-xs text-red-600">{fieldErrors[`rule:${r.id}`]}</span>}
              </div>
            )
          })}
        </div>
      </section>

      <AlertHookKeys token={token} />

      <div id="security-settings-footer" className="flex items-center gap-3 sticky bottom-0 bg-white dark:bg-gray-800 py-2">
        <button id="security-settings-save-btn" onClick={save} disabled={busy || !dirty} className="text-sm px-4 py-1.5 rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50">Save</button>
        {dirty && <button id="security-settings-discard-btn" onClick={() => { setForm(data.values); setRules(data.rule_overrides || {}); setFieldErrors({}) }} className="text-sm text-gray-500">Discard</button>}
        {message && <span className="text-xs text-gray-600 dark:text-gray-300">{message}</span>}
        {data.overridden?.length > 0 && <span className="text-xs text-gray-400 ml-auto">Overrides .env: {data.overridden.join(', ')}</span>}
      </div>
    </div>
  )
}

// drop "by severity / as is" entries so that an untouched rule compares equal
function normalize(rules) {
  return Object.fromEntries(Object.entries(rules)
    .filter(([, o]) => (o.mode && o.mode !== 'default') || o.severity)
    .map(([id, o]) => [id, { mode: o.mode || 'default', ...(o.severity ? { severity: o.severity } : {}) }])
    .sort(([a], [b]) => a.localeCompare(b)))
}

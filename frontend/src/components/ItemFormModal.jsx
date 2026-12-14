import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react'
import DeleteButton from './DeleteButton'
import ZigbeeSwitchList from './ZigbeeSwitchList'
import SwitchHookPanel from './SwitchHookPanel'
import ShutdownAnnouncePanel from './ShutdownAnnouncePanel'
import { EmojiMenu } from './EmojiPicker'
import { securityGet } from '../hooks/useSecurity'
import { OS_OPTIONS, OS_LABELS } from '../data/osOptions'
import { CATEGORIES, CATEGORY_LABELS } from '../data/categories'

const SECRETS_PREFIX = '/app/config/secrets/'

const MGMT_TYPES = ['none', 'ssh-server', 'ssh-compose']

// Uploaded icons: small files are kept as they are (animated GIF, ICO, SVG); larger
// raster images are scaled down in the browser so items.yml stays small.
const ICON_UPLOAD_ACCEPT = 'image/png,image/jpeg,image/gif,image/webp,image/svg+xml,image/x-icon,.ico'
const ICON_KEEP_BYTES = 64 * 1024
const ICON_MAX_BYTES = 200 * 1024       // backend accepts up to 256 KB
const ICON_MAX_FILE_BYTES = 10 * 1024 * 1024
const ICON_MAX_PX = 192

function readAsDataUri(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(new Error('Could not read the file'))
    reader.readAsDataURL(file)
  })
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Not a supported image'))
    img.src = src
  })
}

async function imageFileToDataUri(file) {
  if (file.size > ICON_MAX_FILE_BYTES) throw new Error('The file is too large (max. 10 MB)')
  // Some systems report no type for .ico files; the backend checks the real type anyway
  const type = file.type.startsWith('image/') ? file.type : 'image/x-icon'
  const original = (await readAsDataUri(file)).replace(/^data:[^;,]*/, `data:${type}`)
  const img = await loadImage(original)
  if (file.size <= ICON_KEEP_BYTES) return original
  if (type === 'image/svg+xml') {
    if (file.size <= ICON_MAX_BYTES) return original
    throw new Error('The SVG file is too large (max. 200 KB)')
  }
  const scale = Math.min(1, ICON_MAX_PX / Math.max(img.naturalWidth || 1, img.naturalHeight || 1))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height)
  let result = canvas.toDataURL('image/png')
  if (result.length * 0.75 > ICON_MAX_BYTES) result = canvas.toDataURL('image/webp', 0.9)
  if (result.length * 0.75 > ICON_MAX_BYTES) throw new Error('The image is too large, even after scaling it down')
  return result
}

const splitList = v => String(v || '').split(',').map(t => t.trim()).filter(Boolean)

// Security log sources of an item: comma separated app names / domains, plus clickable suggestions
// of the sources seclog knows (apps and domains of the last 30 days)
export function SecuritySourcesField({ token, value, onChange, error, inputClassName }) {
  const [known, setKnown] = useState(null)
  useEffect(() => {
    if (!token) return undefined
    let active = true
    securityGet(token, '/source-names')
      .then(d => active && setKnown(d.available === false ? null : d))
      .catch(() => {})
    return () => { active = false }
  }, [token])
  const chosen = splitList(value).map(v => v.toLowerCase())
  const add = name => onChange([...splitList(value), name].join(', '))
  const suggestions = known ? [...known.apps, ...known.vhosts].filter(n => !chosen.includes(n.toLowerCase())) : []
  return (
    <>
      <input id="item-form-security-sources-input" className={inputClassName} value={value} onChange={e => onChange(e.target.value)}
        aria-label="Security log sources" placeholder="e.g. nextcloud-home, todo.example.com" />
      {error && <p className="text-xs text-red-600 dark:text-red-400 mt-1">{error}</p>}
      <p className="text-xs text-gray-400 mt-1">Open security alerts of these sources (app or domain) are shown as a warning on the item.</p>
      {suggestions.length > 0 && (
        <div id="item-form-security-sources-suggestions" className="flex flex-wrap gap-1 mt-1">
          {suggestions.slice(0, 30).map(n => (
            <button key={n} type="button" onClick={() => add(n)}
              className="text-xs px-1.5 py-0.5 rounded border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700">
              + {n}
            </button>
          ))}
        </div>
      )}
    </>
  )
}

function slugify(name) {
  return name.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

function emptyForm() {
  return {
    name: '', id: '', category: 'project', description: '',
    url: '', healthCheck: '', tags: '', securitySources: '',
    iconType: 'favicon', iconEmoji: '', iconImage: null, iconInvertDark: false,
    mgmtType: 'none',
    mgmtOs: 'linux',
    mgmtAllowReboot: true,
    mgmtServerId: '',
    mgmtHost: '', mgmtPort: '22', mgmtUser: '', mgmtSshKey: '',
    mgmtCheckInterval: '60', mgmtCpuWarning: '', mgmtMemoryWarning: '',
    mgmtStorageWarnings: [],
    mgmtStorageMonitoring: [],
    mgmtComposeDir: '', mgmtComposeFile: '', mgmtComposeService: '',
    mgmtTokenFile: '',
    psEnabled: false, psGatewayId: '', psDevice: '', psSchedule: [], psShutdownWarning: '1',
  }
}

function itemToForm(item) {
  const m = item.managementInfo
  return {
    name: item.name,
    id: item.id,
    category: item.category,
    description: item.description || '',
    url: item.url || '',
    healthCheck: item.healthCheck || '',
    tags: (item.tags || []).join(', '),
    securitySources: (item.securitySources || []).join(', '),
    iconType: item.iconEmoji ? 'emoji' : item.iconImageId ? 'upload' : 'favicon',
    iconEmoji: item.iconEmoji || '',
    iconImage: null, // newly chosen image; null keeps the saved one
    iconInvertDark: item.iconInvertDark === true,
    mgmtType: m?.type || 'none',
    mgmtOs: m?.os || 'linux',
    mgmtAllowReboot: m?.allowReboot !== false,
    mgmtServerId: m?.serverId || '',
    mgmtHost: m?.host || '',
    mgmtPort: String(m?.port || 22),
    mgmtUser: m?.user || '',
    mgmtSshKey: m?.sshKey || '',
    mgmtCheckInterval: String(m?.checkInterval || 60),
    mgmtCpuWarning: m?.cpuWarning != null ? String(m.cpuWarning) : '',
    mgmtMemoryWarning: m?.memoryWarning != null ? String(m.memoryWarning) : '',
    mgmtStorageWarnings: (m?.storageWarnings || []).map(w => ({ mount: w.mount, percent: String(w.percent) })),
    mgmtStorageMonitoring: (m?.storageMonitoring || []).map(e => ({ path: e.path, maxGb: e.maxGb != null ? String(e.maxGb) : '' })),
    mgmtComposeDir: m?.composeDir || '',
    mgmtComposeFile: m?.composeFile || '',
    mgmtComposeService: m?.composeService || '',
    mgmtTokenFile: item.zigbeeConfig?.tokenFile || '',
    psEnabled: !!item.powerSwitchConfig,
    psGatewayId: item.powerSwitchConfig?.gatewayId || '',
    psDevice: item.powerSwitchConfig?.device || '',
    psSchedule: (item.powerSwitchConfig?.schedule || []).map(e => ({ time: e.time, days: [...e.days], action: e.action })),
    psShutdownWarning: String(item.powerSwitchConfig?.shutdownWarning || 1),
  }
}

// savedImage: the item's currently uploaded icon, kept when no new image was chosen
function formToBody(form, isEdit, savedImage) {
  const body = {
    name: form.name.trim(),
    category: form.category,
  }
  // A workplace only has the main sheet: no URL, health check, security sources or management
  const isWorkplace = form.category === 'workplace'
  if (!isWorkplace && form.url.trim()) body.url = form.url.trim()
  if (!isEdit && form.id.trim()) body.id = form.id.trim()
  if (form.description.trim()) body.description = form.description.trim()
  if (!isWorkplace && form.healthCheck.trim()) body.health_check = form.healthCheck.trim()
  if (form.iconType === 'emoji' && form.iconEmoji) body.icon_emoji = form.iconEmoji
  if (form.iconType === 'upload') body.icon_image = form.iconImage || savedImage
  if (form.iconType !== 'emoji' && form.iconInvertDark) body.icon_invert_dark = true
  body.tags = form.tags.split(',').map(t => t.trim()).filter(Boolean)
  body.security_sources = isWorkplace ? [] : splitList(form.securitySources)
  // The plug that powers the item (Switch sheet)
  if (canHavePowerSwitch(form) && form.psEnabled) {
    body.power_switch = {
      gateway_id: form.psGatewayId,
      device: form.psDevice.trim(),
      schedule: form.psSchedule.map(e => ({ time: e.time, days: e.days.length === WEEKDAYS.length ? 'daily' : e.days, action: e.action })),
    }
    // lead time of the announced shutdown (Linux/macOS ssh-servers)
    if (form.mgmtType === 'ssh-server' && form.mgmtOs !== 'windows') {
      body.power_switch.shutdown_warning = Number(form.psShutdownWarning) || 1
    }
  }
  if (isWorkplace) return body

  // Zigbee2MQTT settings (Switches sheet) of a gateway, next to its remote management
  if (form.category === 'zigbee-gateway') {
    body.zigbee = {}
    if (form.mgmtTokenFile.trim()) body.zigbee.token_file = SECRETS_PREFIX + form.mgmtTokenFile.trim()
  }

  if (form.mgmtType !== 'none') {
    if (form.mgmtType === 'ssh-compose') {
      body.management = {
        type: 'ssh-compose',
        server_id: form.mgmtServerId,
        compose_dir: form.mgmtComposeDir.trim(),
      }
      if (form.mgmtComposeFile.trim()) {
        body.management.compose_file = form.mgmtComposeFile.trim()
      }
      if (form.mgmtComposeService.trim()) {
        body.management.compose_service = form.mgmtComposeService.trim()
      }
    } else {
      body.management = {
        type: form.mgmtType,
        host: form.mgmtHost.trim(),
        port: parseInt(form.mgmtPort, 10) || 22,
        user: form.mgmtUser.trim(),
        ssh_key: SECRETS_PREFIX + form.mgmtSshKey.trim(),
        os: form.mgmtOs || 'linux',
        allow_reboot: form.mgmtAllowReboot,
        storage_warnings: filledStorageWarnings(form).map(w => ({
          mount: w.mount.trim(),
          percent: Number(w.percent),
        })),
        storage_monitoring: filledStorageMonitoring(form).map(e => (
          String(e.maxGb).trim()
            ? { path: e.path.trim(), max_gb: Number(e.maxGb) }
            : { path: e.path.trim() } // measure only, no warning
        )),
        check_interval: Number(form.mgmtCheckInterval) || 60,
      }
      if (form.mgmtCpuWarning.trim()) body.management.cpu_warning = Number(form.mgmtCpuWarning)
      if (form.mgmtMemoryWarning.trim()) body.management.memory_warning = Number(form.mgmtMemoryWarning)
    }
  }

  return body
}

function isIntBetween(value, min, max) {
  const n = Number(value)
  return String(value).trim() !== '' && Number.isInteger(n) && n >= min && n <= max
}

// Rows left completely empty are ignored instead of failing validation
function filledStorageWarnings(form) {
  return form.mgmtStorageWarnings.filter(w => w.mount.trim() || String(w.percent).trim())
}

function filledStorageMonitoring(form) {
  return form.mgmtStorageMonitoring.filter(e => e.path.trim() || String(e.maxGb).trim())
}

// Same rules as the backend: Zigbee2MQTT friendly names without "/"
const ZIGBEE_DEVICE_RE = /^[A-Za-z0-9 _.-]{1,64}$/

// Servers, SSH-managed items and workplaces need no URL
function urlOptional(form) {
  return form.category === 'server' || form.category === 'workplace' || form.mgmtType === 'ssh-server'
}

// Servers (with or without SSH management), SSH-managed items and workplaces can be powered by a zigbee plug.
// The Switch sheet is shown for them whether a plug is connected or not.
function canHavePowerSwitch(form) {
  return form.category === 'workplace' || form.category === 'server' || form.mgmtType === 'ssh-server'
}

// Same rules as the backend: the path is quoted in shell / PowerShell commands
const MONITOR_PATH_RE = /^(\/|[A-Za-z]:\\)[A-Za-z0-9/\\._ -]*$/

function validateStorageMonitoring(form) {
  const seen = new Set()
  for (const e of filledStorageMonitoring(form)) {
    const path = e.path.trim()
    if (!path) return 'Enter a path'
    if (!MONITOR_PATH_RE.test(path)) return `${path}: use an absolute path with letters, numbers, spaces, / \\ . - _ only`
    if (seen.has(path)) return `${path} is listed twice`
    seen.add(path)
    if (String(e.maxGb).trim() === '') continue // measure only
    const gb = Number(e.maxGb)
    if (!Number.isFinite(gb) || gb <= 0) return `Limit for ${path} must be a number of GB greater than 0, or empty`
  }
  return null
}

function validateStorageWarnings(form) {
  const seen = new Set()
  for (const w of filledStorageWarnings(form)) {
    const mount = w.mount.trim()
    if (!mount) return 'Enter a mount point'
    if (seen.has(mount)) return `${mount} is listed twice`
    seen.add(mount)
    const pct = Number(w.percent)
    if (!Number.isInteger(pct) || pct < 1 || pct > 100) return `Percentage for ${mount} must be 1–100`
  }
  return null
}

const TABS = [
  ['main', 'Main'], ['switches', 'Switches'], ['switch', 'Switch'], ['mgmt', 'Remote Mgmt.'],
  ['monitoring', 'Monitoring'], ['security', 'Security'],
]

const SWITCHES_ERROR_KEYS = ['mgmtTokenFile', 'zigbee.token_file']
const SWITCH_ERROR_KEYS = ['psGatewayId', 'psDevice', 'psSchedule', 'power_switch']

const MONITORING_ERROR_KEYS = [
  'mgmtCheckInterval', 'mgmtCpuWarning', 'mgmtMemoryWarning', 'mgmtStorageWarnings', 'mgmtStorageMonitoring',
  'management.check_interval', 'management.cpu_warning', 'management.memory_warning',
  'management.storage_warnings', 'management.storage_monitoring',
]

// Sheet that shows the field of an error key
function tabOfErrorKey(key) {
  if (MONITORING_ERROR_KEYS.includes(key)) return 'monitoring'
  if (SWITCHES_ERROR_KEYS.includes(key)) return 'switches'
  if (SWITCH_ERROR_KEYS.includes(key)) return 'switch'
  if (key === 'securitySources' || key === 'security_sources') return 'security'
  return key.startsWith('mgmt') || key.startsWith('management') ? 'mgmt' : 'main'
}

// The first tab (in display order) whose fields contain one of the given errors
function tabForErrors(errs) {
  const keys = Object.keys(errs).filter(k => errs[k] && k !== '_general')
  if (keys.length === 0) return null
  return TABS.map(([t]) => t).find(t => keys.some(k => tabOfErrorKey(k) === t))
}

function validateForm(form, savedImage) {
  const errs = {}
  if (!form.name.trim()) errs.name = 'Required'
  if (!form.url.trim() && !urlOptional(form)) errs.url = 'Required'
  if (form.iconType === 'emoji' && !form.iconEmoji) errs.iconEmoji = 'Select an emoji'
  if (form.iconType === 'upload' && !(form.iconImage || savedImage)) errs.iconImage = 'Choose an image'
  if (canHavePowerSwitch(form) && form.psEnabled) {
    const device = form.psDevice.trim()
    if (!form.psGatewayId) errs.psGatewayId = 'Choose a gateway'
    if (!device) errs.psDevice = 'Required'
    else if (!ZIGBEE_DEVICE_RE.test(device) || /^bridge\b/i.test(device)) errs.psDevice = 'Letters, numbers, spaces, . - _ only'
    for (const e of form.psSchedule) {
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(e.time)) { errs.psSchedule = 'Enter a time for each event'; break }
      if (e.days.length === 0) { errs.psSchedule = `${e.time}: choose at least one day`; break }
    }
  }
  if (form.mgmtType !== 'none') {
    if (form.mgmtType === 'ssh-compose') {
      if (!form.mgmtServerId) errs.mgmtServerId = 'Required'
      if (!form.mgmtComposeDir.trim()) errs.mgmtComposeDir = 'Required'
    } else {
      if (!form.mgmtHost.trim()) errs.mgmtHost = 'Required'
      if (!form.mgmtUser.trim()) errs.mgmtUser = 'Required'
      if (!form.mgmtSshKey.trim()) errs.mgmtSshKey = 'Required'
      const swErr = validateStorageWarnings(form)
      if (swErr) errs.mgmtStorageWarnings = swErr
      const smErr = validateStorageMonitoring(form)
      if (smErr) errs.mgmtStorageMonitoring = smErr
      for (const key of ['mgmtCpuWarning', 'mgmtMemoryWarning']) {
        if (form[key].trim() && !isIntBetween(form[key], 1, 100)) errs[key] = '1–100 or empty'
      }
      if (!isIntBetween(form.mgmtCheckInterval, 10, 86400)) errs.mgmtCheckInterval = '10–86400 seconds'
    }
  }
  return Object.keys(errs).length ? errs : null
}

// ─── Small field components ───────────────────────────────────────────────────

function Field({ id, label, error, required, children }) {
  return (
    <div id={id}>
      <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">
        {label}{required && <span className="text-red-500 ml-0.5">*</span>}
      </label>
      {children}
      {error && <p className="text-xs text-red-600 mt-0.5">{error}</p>}
    </div>
  )
}

const inputClass = (hasError) =>
  `w-full border rounded px-2.5 py-1.5 text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500 ${
    hasError ? 'border-red-400' : 'border-gray-300 dark:border-gray-600'
  }`

function SshKeyInfoPopover() {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)

  useEffect(() => {
    if (!open) return
    function handleClick(e) {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false)
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [open])

  return (
    <div id="item-form-ssh-key-info" className="relative inline-flex" ref={ref}>
      <button
        type="button"
        id="item-form-ssh-key-info-btn"
        onClick={() => setOpen(o => !o)}
        className="text-gray-400 hover:text-blue-500 dark:hover:text-blue-400 transition-colors leading-none"
        title="How to set up SSH keys"
      >
        <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="10" />
          <line x1="12" y1="16" x2="12" y2="12" />
          <line x1="12" y1="8" x2="12.01" y2="8" />
        </svg>
      </button>

      {open && (
        <div id="item-form-ssh-key-info-panel" className="absolute left-0 top-5 z-50 w-80 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-lg shadow-xl p-3 text-xs text-gray-700 dark:text-gray-300 flex flex-col gap-2">
          <p className="font-semibold text-gray-900 dark:text-white">Setting up SSH key access</p>
          <p>1. Generate a key pair on the dashboard host:</p>
          <pre className="bg-gray-100 dark:bg-gray-800 rounded px-2 py-1.5 text-gray-800 dark:text-gray-200 overflow-x-auto whitespace-pre-wrap">{`ssh-keygen -t ed25519 \\\n  -f config/secrets/<filename> \\\n  -N ""`}</pre>
          <p>2. Copy the public key to the target server:</p>
          <pre className="bg-gray-100 dark:bg-gray-800 rounded px-2 py-1.5 text-gray-800 dark:text-gray-200 overflow-x-auto whitespace-pre-wrap">{`ssh-copy-id -i config/secrets/<filename>.pub user@server`}</pre>
          <p className="text-gray-500 dark:text-gray-400">The private key file stays in <code className="bg-gray-100 dark:bg-gray-800 px-0.5 rounded">config/secrets/</code> on the dashboard host. Enter only the filename (without path) in the field above.</p>
        </div>
      )}
    </div>
  )
}

// ─── Main component ───────────────────────────────────────────────────────────

// Per-mountpoint storage warning thresholds. Mount points reported by the server
// (existing items only) are offered as quick-add chips; any mount can be typed in.
function StorageWarningsEditor({ rows, onChange, knownMounts, error }) {
  // inputClass sets w-full, which would override the widths below and squash the mount input
  const rowInput = inputClass(false).replace('w-full ', '')
  const configured = new Set(rows.map(r => r.mount.trim()))
  const suggestions = knownMounts.filter(m => !configured.has(m))

  function update(idx, key, value) {
    onChange(rows.map((r, i) => (i === idx ? { ...r, [key]: value } : r)))
  }

  return (
    <Field id="item-form-storage-warnings-field" label="Storage warnings" error={error}>
      <p className="text-xs text-gray-400 dark:text-gray-500 mb-2">
        Show a warning when a mount point's usage reaches the given percentage. Mount points without an entry are not checked.
      </p>
      {rows.length > 0 && (
        <div id="item-form-storage-warnings-list" className="flex flex-col gap-1.5 mb-2">
          {rows.map((row, idx) => (
            <div key={idx} className="flex items-center gap-2">
              <input
                className={`${rowInput} flex-1 min-w-0`}
                value={row.mount}
                onChange={e => update(idx, 'mount', e.target.value)}
                placeholder="/  or  C:\"
                list="item-form-storage-mounts-list"
                aria-label="Mount point"
              />
              <span className="text-xs text-gray-500 dark:text-gray-400 whitespace-nowrap">warn at ≥</span>
              <input
                className={`${rowInput} w-20 shrink-0`}
                type="number"
                min="1"
                max="100"
                value={row.percent}
                onChange={e => update(idx, 'percent', e.target.value)}
                placeholder="90"
                aria-label="Warning percentage"
              />
              <span className="text-xs text-gray-500 dark:text-gray-400">%</span>
              <button
                type="button"
                onClick={() => onChange(rows.filter((_, i) => i !== idx))}
                title="Remove"
                className="text-gray-400 hover:text-red-500 text-sm leading-none px-1"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}
      <datalist id="item-form-storage-mounts-list">
        {suggestions.map(m => <option key={m} value={m} />)}
      </datalist>
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          id="item-form-storage-warnings-add-btn"
          onClick={() => onChange([...rows, { mount: '', percent: '90' }])}
          className="text-xs px-2 py-1 rounded border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
        >
          + Add mount point
        </button>
        {suggestions.map(m => (
          <button
            key={m}
            type="button"
            onClick={() => onChange([...rows, { mount: m, percent: '90' }])}
            title={`Add warning for ${m}`}
            className="text-xs px-1.5 py-0.5 rounded bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600"
          >
            + {m}
          </button>
        ))}
      </div>
    </Field>
  )
}

// Usage within a path (measured with du / Get-ChildItem), warning at a maximum in GB
function StorageMonitoringEditor({ rows, onChange, error }) {
  const rowInput = inputClass(false).replace('w-full ', '')

  function update(idx, key, value) {
    onChange(rows.map((r, i) => (i === idx ? { ...r, [key]: value } : r)))
  }

  return (
    <Field id="item-form-storage-monitoring-field" label="Storage monitoring" error={error}>
      <p className="text-xs text-gray-400 dark:text-gray-500 mb-2">
        Measures the storage used within a path (including subdirectories; symlinks are followed) and shows it in the server details, at most every 5 minutes. With a size set, a warning is shown once usage reaches it; leave it empty to only measure.
      </p>
      {rows.length > 0 && (
        <div id="item-form-storage-monitoring-list" className="flex flex-col gap-1.5 mb-2">
          {rows.map((row, idx) => (
            <div key={idx} className="flex items-center gap-2">
              <input
                className={`${rowInput} flex-1 min-w-0`}
                value={row.path}
                onChange={e => update(idx, 'path', e.target.value)}
                placeholder="/srv/data  or  D:\Backups"
                aria-label="Path"
              />
              <span className="text-xs text-gray-500 dark:text-gray-400 whitespace-nowrap">warn at ≥</span>
              <input
                className={`${rowInput} w-20 shrink-0`}
                type="number"
                min="0"
                step="any"
                value={row.maxGb}
                onChange={e => update(idx, 'maxGb', e.target.value)}
                placeholder="off"
                aria-label="Maximum in GB"
              />
              <span className="text-xs text-gray-500 dark:text-gray-400">GB</span>
              <button
                type="button"
                onClick={() => onChange(rows.filter((_, i) => i !== idx))}
                title="Remove"
                className="text-gray-400 hover:text-red-500 text-sm leading-none px-1"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}
      <button
        type="button"
        id="item-form-storage-monitoring-add-btn"
        onClick={() => onChange([...rows, { path: '', maxGb: '' }])}
        className="text-xs px-2 py-1 rounded border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
      >
        + Add path
      </button>
    </Field>
  )
}

// Small on/off toggle to test a switch right from the form
// Test toggle for a plug: switches it directly, without the shutdown sequence of the card's power button
function TestToggle({ device, devices, disabledReason: reason, blockOff, onTest, onResult }) {
  const [busy, setBusy] = useState(false)
  const known = devices.find(d => d.name === device)
  const on = known?.state === 'ON'
  const disabledReason = reason
    || (!device ? 'Enter a device name' : !known ? `"${device}" is not a switch known to the gateway` : null)

  async function toggle() {
    const target = on ? 'off' : 'on'
    if (target === 'off' && blockOff) { onResult(blockOff, true); return }
    setBusy(true)
    try {
      await onTest(device, target)
      onResult(`${device} switched ${target}`, false)
    } catch (e) {
      onResult(e.message, true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <button
      type="button"
      id="item-form-switch-test-toggle"
      role="switch"
      aria-checked={on}
      aria-label={`Test ${device || 'switch'}`}
      title={disabledReason || `Test: switch ${on ? 'off' : 'on'}`}
      disabled={!!disabledReason || busy}
      onClick={toggle}
      className={`relative shrink-0 w-8 h-[18px] rounded-full transition-colors disabled:opacity-40 ${on ? 'bg-green-500' : 'bg-gray-300 dark:bg-gray-600'} ${busy ? 'animate-pulse' : ''}`}
    >
      <span className={`absolute top-0.5 left-0.5 w-3.5 h-3.5 rounded-full bg-white shadow transition-transform ${on ? 'translate-x-3.5' : ''}`} />
    </button>
  )
}

// Footer buttons of the dialog: icon on phones, text from sm up
const FOOTER_BUTTON = 'text-sm rounded px-3 sm:px-4 py-2 sm:py-1.5 disabled:opacity-50 transition-colors flex items-center justify-center'

const svgIcon = children => (
  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
)

const ICONS = {
  trash: svgIcon(<><polyline points="3 6 5 6 21 6" /><path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6" /><path d="M10 11v6M14 11v6" /><path d="M9 6V4a1 1 0 011-1h4a1 1 0 011 1v2" /></>),
  copy: svgIcon(<><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" /></>),
  cancel: svgIcon(<><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></>),
  save: svgIcon(<polyline points="20 6 9 17 4 12" />),
  add: svgIcon(<><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></>),
}

function FooterLabel({ icon, text }) {
  return (
    <>
      <span className="sm:hidden flex items-center">{icon}</span>
      <span className="hidden sm:inline">{text}</span>
    </>
  )
}

const SMALL_BUTTON = 'text-xs px-2 py-1 rounded border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700'

const WEEKDAYS = [['mon', 'Mo'], ['tue', 'Tu'], ['wed', 'We'], ['thu', 'Th'], ['fri', 'Fr'], ['sat', 'Sa'], ['sun', 'Su']]
const ALL_DAYS = WEEKDAYS.map(([d]) => d)

// Scheduled on/off events of the plug: time, daily or weekdays, on/off
function ScheduleEditor({ rows, onChange, isServer, error }) {
  const rowInput = inputClass(false).replace('w-full ', '')

  function update(idx, patch) {
    onChange(rows.map((r, i) => (i === idx ? { ...r, ...patch } : r)))
  }
  function toggleDay(idx, day) {
    const days = rows[idx].days.includes(day) ? rows[idx].days.filter(d => d !== day) : [...rows[idx].days, day]
    update(idx, { days: ALL_DAYS.filter(d => days.includes(d)) })
  }

  return (
    <Field id="item-form-switch-schedule-field" label="Schedule" error={error}>
      <p className="text-xs text-gray-400 dark:text-gray-500 mb-2">
        Switches at the given time (local time of the dashboard) – on only if the plug is not already on, off only if it is
        not already off.{isServer && ' Off shuts the server down over SSH first.'}
      </p>
      {rows.length > 0 && (
        <div id="item-form-switch-schedule-list" className="flex flex-col gap-2 mb-2">
          {rows.map((row, idx) => {
            const daily = row.days.length === ALL_DAYS.length
            return (
              <div key={idx} className="flex flex-wrap items-center gap-2 border border-gray-200 dark:border-gray-700 rounded px-2 py-1.5">
                <input
                  type="time"
                  className={`${rowInput} w-[6.5rem]`}
                  value={row.time}
                  onChange={e => update(idx, { time: e.target.value })}
                  aria-label="Time"
                />
                <select
                  className={`${rowInput} w-[4.5rem]`}
                  value={row.action}
                  onChange={e => update(idx, { action: e.target.value })}
                  aria-label="Action"
                >
                  <option value="on">On</option>
                  <option value="off">Off</option>
                </select>
                <button
                  type="button"
                  onClick={() => update(idx, { days: daily ? [] : [...ALL_DAYS] })}
                  aria-pressed={daily}
                  className={`text-xs px-2 py-1 rounded border ${daily ? 'bg-blue-600 border-blue-600 text-white' : 'border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300'}`}
                >
                  Daily
                </button>
                <span className="flex gap-0.5" role="group" aria-label="Weekdays">
                  {WEEKDAYS.map(([day, short]) => {
                    const on = row.days.includes(day)
                    return (
                      <button
                        key={day}
                        type="button"
                        onClick={() => toggleDay(idx, day)}
                        aria-pressed={on}
                        aria-label={day}
                        className={`text-[11px] w-6 h-6 rounded ${on ? 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-100 font-medium' : 'text-gray-400 dark:text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-700'}`}
                      >
                        {short}
                      </button>
                    )
                  })}
                </span>
                <span className="flex-1" />
                <button
                  type="button"
                  onClick={() => onChange(rows.filter((_, i) => i !== idx))}
                  title="Remove event"
                  aria-label="Remove event"
                  className="text-gray-400 hover:text-red-500 text-sm leading-none px-1"
                >
                  ✕
                </button>
              </div>
            )
          })}
        </div>
      )}
      <button
        type="button"
        className={SMALL_BUTTON}
        id="item-form-switch-schedule-add-btn"
        onClick={() => onChange([...rows, { time: '', days: [...ALL_DAYS], action: rows.length % 2 ? 'off' : 'on' }])}
      >
        + Add event
      </button>
    </Field>
  )
}

// Switch sheet of a server / workplace: the zigbee plug (gateway + device) that powers it
function PowerSwitchSheet({ form, set, gateways, devices, blockOff, onTest, errors, hookItemId, announceItemId, token }) {
  const [testResult, setTestResult] = useState(null) // { msg, isError }
  const gatewayName = gateways.find(g => g.id === form.psGatewayId)?.name

  if (!form.psEnabled) {
    return (
      <div id="item-form-switch-sheet" className="flex flex-col gap-3 items-start">
        <p className="text-xs text-gray-500 dark:text-gray-400">
          No power switch connected. Connect a Zigbee plug to get a power button on this item&apos;s card
          {form.mgmtType === 'ssh-server' && '; switching it off shuts the server down over SSH first'}.
        </p>
        {gateways.length === 0
          ? <p className="text-xs text-amber-700 dark:text-amber-400">Add a &quot;Tool: Zigbee&quot; item (Zigbee2MQTT gateway) first.</p>
          : (
            <button
              type="button"
              id="item-form-switch-add-btn"
              className={SMALL_BUTTON}
              onClick={() => {
                set('psEnabled', true)
                if (!form.psGatewayId && gateways.length === 1) set('psGatewayId', gateways[0].id)
              }}
            >
              + Add switch
            </button>
          )}
      </div>
    )
  }

  return (
    <div id="item-form-switch-sheet" className="flex flex-col gap-3">
      <p className="text-xs text-gray-500 dark:text-gray-400">
        The Zigbee plug that powers this item. Its card gets a power button
        {form.mgmtType === 'ssh-server' && '; switching off shuts the server down over SSH first'}.
      </p>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Gateway" required error={errors.psGatewayId}>
          <select
            className={inputClass(errors.psGatewayId)}
            value={form.psGatewayId}
            id="item-form-switch-gateway-select"
            onChange={e => set('psGatewayId', e.target.value)}
            aria-label="Gateway"
          >
            <option value="">Select a gateway…</option>
            {gateways.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
        </Field>
        <Field label="Device" required error={errors.psDevice}>
          <div className="flex items-center gap-2">
            <input
              className={inputClass(errors.psDevice)}
              value={form.psDevice}
              id="item-form-switch-device-input"
              onChange={e => set('psDevice', e.target.value)}
              placeholder="Steckdose4"
              aria-label="Device"
              list="item-form-zigbee-devices-list"
            />
            <TestToggle
              device={form.psDevice.trim()}
              devices={devices}
              disabledReason={form.psGatewayId ? null : 'Choose a gateway first'}
              blockOff={blockOff}
              onTest={onTest}
              onResult={(msg, isError) => setTestResult({ msg, isError })}
            />
          </div>
          <datalist id="item-form-zigbee-devices-list">
            {devices.map(d => <option key={d.name} value={d.name} />)}
          </datalist>
        </Field>
      </div>
      <p className="text-xs text-gray-400 dark:text-gray-500">
        Device = Zigbee2MQTT friendly name{gatewayName ? ` on ${gatewayName}` : ''}. The toggle tests the plug right away.
      </p>
      {testResult && (
        <p id="item-form-switch-test-result" className={`text-xs ${testResult.isError ? 'text-red-600 dark:text-red-400' : 'text-green-700 dark:text-green-400'}`}>
          {testResult.msg}
        </p>
      )}
      <ScheduleEditor
        rows={form.psSchedule}
        onChange={rows => set('psSchedule', rows)}
        isServer={form.mgmtType === 'ssh-server'}
        error={errors.psSchedule}
      />
      {form.mgmtType === 'ssh-server' && (
        <ShutdownAnnouncePanel
          os={form.mgmtOs || 'linux'}
          user={form.mgmtUser.trim()}
          value={form.psShutdownWarning}
          onChange={v => set('psShutdownWarning', v)}
          testItemId={announceItemId}
          token={token}
        />
      )}
      <SwitchHookPanel itemId={hookItemId} token={token} isServer={form.mgmtType === 'ssh-server'} />
      <div>
        <button
          type="button"
          className={`${SMALL_BUTTON} hover:text-red-600 dark:hover:text-red-400`}
          id="item-form-switch-remove-btn"
          onClick={() => { set('psEnabled', false); setTestResult(null) }}
        >
          Remove switch
        </button>
      </div>
    </div>
  )
}

export default function ItemFormModal({ item, token, icon, onReloadIcon, servers = [], gateways = [], onSave, onSaveCopy, onDelete, onClose }) {
  const isEdit = !!item
  const [form, setForm] = useState(isEdit ? itemToForm(item) : emptyForm())
  const [idTouched, setIdTouched] = useState(isEdit)
  const [errors, setErrors] = useState({})
  const [serverErrors, setServerErrors] = useState({})
  const [loading, setLoading] = useState(false)
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false)
  const emojiButtonRef = useRef(null)
  const iconFileRef = useRef(null)
  const [iconUpload, setIconUpload] = useState({ loading: false, error: null })
  const [iconReload, setIconReload] = useState({ loading: false, message: null })
  const [knownMounts, setKnownMounts] = useState([])
  const [tabState, setTab] = useState('main')
  // Monitoring only exists for SSH servers, Switches (connected plugs) for zigbee gateways,
  // Switch (the plug that powers the item) for servers, SSH servers and workplaces; a workplace has no other sheets
  const visibleTabs = form.category === 'workplace'
    ? TABS.filter(([t]) => t === 'main' || t === 'switch')
    : TABS.filter(([t]) => (t !== 'monitoring' || form.mgmtType === 'ssh-server')
      && (t !== 'switch' || canHavePowerSwitch(form))
      && (t !== 'switches' || form.category === 'zigbee-gateway'))
  const tab = visibleTabs.some(([t]) => t === tabState) ? tabState
    : visibleTabs.some(([t]) => t === 'mgmt') && tabState === 'monitoring' ? 'mgmt' : 'main'

  // Tab bar: fade the edges that have more tabs behind them, keep the active tab visible
  const tabsRef = useRef(null)
  const [tabFade, setTabFade] = useState({ left: false, right: false })
  const updateTabFade = useCallback(() => {
    const el = tabsRef.current
    if (!el) return
    const left = el.scrollLeft > 1
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1
    setTabFade(f => (f.left === left && f.right === right ? f : { left, right }))
  }, [])
  useEffect(() => {
    updateTabFade()
    window.addEventListener('resize', updateTabFade)
    return () => window.removeEventListener('resize', updateTabFade)
  }, [updateTabFade, visibleTabs.length])
  useEffect(() => {
    document.getElementById(`item-form-tab-${tab}`)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [tab])
  const fadeMask = `linear-gradient(to right, ${tabFade.left ? 'transparent, #000 1.5rem' : '#000'}, ${tabFade.right ? '#000 calc(100% - 1.5rem), transparent' : '#000'})`
  const tabFadeStyle = tabFade.left || tabFade.right ? { maskImage: fadeMask, WebkitMaskImage: fadeMask } : undefined

  // Remember the dialog height while the Main sheet is shown, so the other sheet keeps
  // that height instead of making the dialog jump (it scrolls if it needs more room).
  const dialogRef = useRef(null)
  const mainHeight = useRef(null)
  useLayoutEffect(() => {
    if (tab === 'main' && dialogRef.current) mainHeight.current = dialogRef.current.offsetHeight
  })

  // For existing SSH servers, look up the mount points the server reports (cached by the backend)
  const isSshServerItem = isEdit && item.managementInfo?.type === 'ssh-server'
  useEffect(() => {
    if (!isSshServerItem || !token) return
    let cancelled = false
    fetch(`api/items/${item.id}/details`, { headers: { Authorization: `Basic ${token}` } })
      .then(res => (res.ok ? res.json() : null))
      .then(data => { if (data && !cancelled) setKnownMounts((data.storageList || []).map(s => s.mount)) })
      .catch(() => { /* suggestions are optional */ })
    return () => { cancelled = true }
  }, [isSshServerItem, item?.id, token])

  // Switch sheet: suggest the switch devices the chosen gateway knows (with their state, for the test toggle)
  const [zigbeeDevices, setZigbeeDevices] = useState([])
  const psGatewayId = form.psEnabled ? form.psGatewayId : ''
  useEffect(() => {
    setZigbeeDevices([])
    if (!psGatewayId || !token) return
    let cancelled = false
    fetch(`api/items/${psGatewayId}/zigbee/devices`, { headers: { Authorization: `Basic ${token}` } })
      .then(res => (res.ok ? res.json() : null))
      .then(data => { if (data && !cancelled) setZigbeeDevices(data.devices || []) })
      .catch(() => { /* suggestions are optional */ })
    return () => { cancelled = true }
  }, [psGatewayId, token])

  // Test toggle: switches the device on the chosen gateway and updates the shown state
  async function testZigbeeSwitch(device, state) {
    const res = await fetch(`api/items/${psGatewayId}/zigbee/devices/${encodeURIComponent(device)}/${state}`, {
      method: 'POST',
      headers: { Authorization: `Basic ${token}` },
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(body.error || `Switch failed (${res.status})`)
    setZigbeeDevices(list => list.map(d => (d.name === device ? { ...d, state: body.state } : d)))
  }

  // A workplace has no remote management
  function setCategory(category) {
    set('category', category)
    if (category === 'workplace') set('mgmtType', 'none')
  }

  // Auto-fill ID from name while the user hasn't manually edited it
  useEffect(() => {
    if (!idTouched) {
      set('id', slugify(form.name))
    }
  }, [form.name]) // eslint-disable-line react-hooks/exhaustive-deps

  function set(key, value) {
    setForm(f => ({ ...f, [key]: value }))
    setErrors(e => ({ ...e, [key]: undefined }))
    setServerErrors(e => ({ ...e, [key]: undefined }))
  }

  // Saved favicon settings → show (and reload) the item's cached icon. Otherwise (new item,
  // switched from emoji, changed URL) load a preview for the current form values.
  const iconMatchesSaved = isEdit && !item.iconEmoji && !item.iconImageId
    && form.url.trim() === (item.url || '') && form.healthCheck.trim() === (item.healthCheck || '')
  const previewKey = form.iconType === 'favicon' && !iconMatchesSaved && form.category !== 'workplace' && form.url.trim()
    ? JSON.stringify([form.url.trim(), form.healthCheck.trim()])
    : null
  const [preview, setPreview] = useState({ key: null, icon: null, loading: false })
  const [previewNonce, setPreviewNonce] = useState(0)
  const prevPreviewRef = useRef({ key: null, nonce: 0 })

  useEffect(() => {
    if (!previewKey || !token) return
    // Load right away when switching to favicon or reloading; debounce while the URL is typed
    const prev = prevPreviewRef.current
    const immediate = prev.key === null || prev.nonce !== previewNonce
    prevPreviewRef.current = { key: previewKey, nonce: previewNonce }
    const [url, healthCheck] = JSON.parse(previewKey)
    let cancelled = false
    setPreview(p => ({ ...p, loading: true }))
    const timer = setTimeout(() => {
      fetch('api/items/icon/preview', {
        method: 'POST',
        headers: { Authorization: `Basic ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, health_check: healthCheck || undefined }),
      })
        .then(res => (res.ok ? res.json() : { icon: null }))
        .catch(() => ({ icon: null }))
        .then(({ icon: found }) => {
          if (!cancelled) setPreview({ key: previewKey, icon: found || null, loading: false })
        })
    }, immediate ? 0 : 600)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [previewKey, previewNonce, token])

  useEffect(() => {
    if (!previewKey) prevPreviewRef.current = { key: null, nonce: previewNonce }
  }, [previewKey, previewNonce])

  const shownIcon = iconMatchesSaved ? icon : preview.key === previewKey ? preview.icon : null
  const iconLoading = iconMatchesSaved ? iconReload.loading : preview.loading
  const iconMessage = iconMatchesSaved
    ? iconReload.message
    : previewKey && !preview.loading && preview.key === previewKey && !preview.icon
      ? 'No icon found for this URL — the app may be unreachable.'
      : null

  async function handleReloadIcon() {
    if (!iconMatchesSaved) { setPreviewNonce(n => n + 1); return }
    setIconReload({ loading: true, message: null })
    try {
      const { found } = await onReloadIcon(item.id)
      setIconReload({ loading: false, message: found ? null : 'No icon found — the app may be unreachable.' })
    } catch (e) {
      setIconReload({ loading: false, message: `Reload failed: ${e.message}` })
    }
  }

  // The saved uploaded icon comes from the icons map (not part of the item list)
  const savedImage = isEdit && item.iconImageId ? icon || null : null
  const uploadedImage = form.iconImage || savedImage

  async function handleIconFile(e) {
    const file = e.target.files?.[0]
    e.target.value = '' // allow choosing the same file again
    if (!file) return
    setIconUpload({ loading: true, error: null })
    try {
      set('iconImage', await imageFileToDataUri(file))
      setIconUpload({ loading: false, error: null })
    } catch (err) {
      setIconUpload({ loading: false, error: err.message })
    }
  }

  const closeEmojiPicker = useCallback(() => setEmojiPickerOpen(false), [])

  // Set errors and switch to the tab that shows them, so they are not hidden
  function showErrors(errs, setter) {
    setter(errs)
    const errTab = tabForErrors(errs)
    if (errTab) setTab(errTab)
  }

  async function handleSubmit(e) {
    e.preventDefault()
    const clientErrors = validateForm(form, savedImage)
    if (clientErrors) { showErrors(clientErrors, setErrors); return }

    setLoading(true)
    setServerErrors({})
    try {
      await onSave(formToBody(form, isEdit, savedImage))
      onClose()
    } catch (err) {
      if (err.fields) {
        showErrors(err.fields, setServerErrors)
      } else {
        setServerErrors({ _general: err.message })
      }
    } finally {
      setLoading(false)
    }
  }

  async function handleSaveAsCopy() {
    const clientErrors = validateForm(form, savedImage)
    if (clientErrors) { showErrors(clientErrors, setErrors); return }

    setLoading(true)
    setServerErrors({})
    try {
      const body = formToBody(form, true, savedImage) // omit id — backend generates one
      delete body.id
      if (form.name.trim() === item.name) {
        body.name = `${body.name} (copy)`
      }
      await onSaveCopy(body)
      onClose()
    } catch (err) {
      if (err.fields) {
        showErrors(err.fields, setServerErrors)
      } else {
        setServerErrors({ _general: err.message })
      }
    } finally {
      setLoading(false)
    }
  }

  // Servers with ssh-server management are the ones usable as compose targets
  const sshServers = servers.filter(s => s.managementInfo?.type === 'ssh-server')
  // The card's power button shuts an online server down first; the test toggle does not
  const blockOff = isEdit && form.mgmtType === 'ssh-server' && item.managementInfo?.type === 'ssh-server' && item.status === 'online'
    ? `${item.name} is online – use the power button on its card, it shuts the server down first`
    : null
  const isWorkplace = form.category === 'workplace'

  const showSsh = form.mgmtType !== 'none'
  const showServerPicker = form.mgmtType === 'ssh-compose'
  const showComposeFields = form.mgmtType === 'ssh-compose'

  const allErrors = { ...serverErrors, ...errors }
  const tabHasErrors = (t) => Object.keys(allErrors).some(k =>
    allErrors[k] && k !== '_general' && tabOfErrorKey(k) === t)

  const err = (key) => errors[key] || serverErrors[key] || serverErrors[`management.${key.replace('mgmt', '').toLowerCase()}`]

  return (
    <div id="item-form-modal" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 dark:bg-black/60 p-4">
      <div
        id="item-form-dialog"
        ref={dialogRef}
        className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl w-full max-w-lg max-h-[90vh] flex flex-col"
        style={tab !== 'main' && mainHeight.current ? { height: mainHeight.current } : undefined}
      >
        {/* Header */}
        <div id="item-form-header" className="flex items-center justify-between px-4 py-3 border-b border-gray-200 dark:border-gray-700">
          <h2 id="item-form-title" className="text-base font-semibold text-gray-900 dark:text-white">{isEdit ? 'Edit item' : 'Add item'}</h2>
          <button id="item-form-close-btn" onClick={onClose} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 text-lg leading-none">✕</button>
        </div>

        {/* Sheet tabs */}
        {/* On phones the tabs do not fit: the bar scrolls sideways (no scrollbar), faded edges show there is more.
            The bottom line is an inset shadow - a border would be cut off by the scroll container. */}
        <div
          id="item-form-tabs"
          ref={tabsRef}
          onScroll={updateTabFade}
          role="tablist"
          style={tabFadeStyle}
          className="scroll-tabs flex gap-1 px-4 shrink-0 shadow-[inset_0_-1px_0_theme(colors.gray.200)] dark:shadow-[inset_0_-1px_0_theme(colors.gray.700)]"
        >
          {visibleTabs.map(([value, label]) => (
            <button
              key={value}
              id={`item-form-tab-${value}`}
              type="button"
              role="tab"
              aria-selected={tab === value}
              onClick={() => setTab(value)}
              className={`relative shrink-0 whitespace-nowrap px-3 py-2 text-sm border-b-2 transition-colors ${
                tab === value
                  ? 'border-blue-600 text-blue-600 dark:border-blue-400 dark:text-blue-400 font-medium'
                  : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'
              }`}
            >
              {label}
              {tabHasErrors(value) && (
                <span className="absolute top-1.5 right-0.5 w-1.5 h-1.5 rounded-full bg-red-500" title="Contains errors" />
              )}
            </button>
          ))}
        </div>

        {/* Scrollable body */}
        <form id="item-form" onSubmit={handleSubmit} className="flex-1 min-h-0 overflow-y-auto px-4 py-4 flex flex-col gap-4">

          {serverErrors._general && (
            <p id="item-form-general-error" className="text-sm text-red-600 bg-red-50 rounded px-3 py-2">{serverErrors._general}</p>
          )}

          {tab === 'main' && (<>
          {/* Basic fields */}
          <div className="grid grid-cols-2 gap-3">
            <Field label="Name" required error={err('name')} >
              <input
                className={inputClass(err('name'))}
                value={form.name}
                id="item-form-name-input"
                onChange={e => set('name', e.target.value)}
                placeholder="My API"
              />
            </Field>
            <Field label="ID" error={err('id')}>
              <input
                className={`${inputClass(err('id'))} ${isEdit ? 'bg-gray-50 dark:bg-gray-600 text-gray-500' : ''}`}
                value={form.id}
                readOnly={isEdit}
                id="item-form-id-input"
                onChange={e => { setIdTouched(true); set('id', e.target.value) }}
                placeholder="my-api"
              />
            </Field>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Category">
              <select
                className={inputClass(false)}
                value={form.category}
                id="item-form-category-select"
                onChange={e => setCategory(e.target.value)}
              >
                {CATEGORIES.map(c => <option key={c} value={c}>{CATEGORY_LABELS[c] ?? c}</option>)}
              </select>
            </Field>
            <Field label="Tags">
              <input
                className={inputClass(false)}
                value={form.tags}
                id="item-form-tags-input"
                onChange={e => set('tags', e.target.value)}
                placeholder="docker, api"
              />
            </Field>
          </div>

          {!isWorkplace && (
          <Field label="URL" required={!urlOptional(form)} error={err('url')}>
            <input
              className={inputClass(err('url'))}
              value={form.url}
              id="item-form-url-input"
              onChange={e => set('url', e.target.value)}
              placeholder="https://api.example.com"
            />
          </Field>
          )}

          {form.mgmtType !== 'ssh-server' && !isWorkplace && (
            <Field label="Health check URL">
              <input
                className={inputClass(false)}
                value={form.healthCheck}
                id="item-form-health-check-input"
                onChange={e => set('healthCheck', e.target.value)}
                placeholder="https://api.example.com/health  (defaults to URL)"
              />
            </Field>
          )}

          <Field label="Description">
            <textarea
              className={`${inputClass(false)} resize-none`}
              rows={2}
              value={form.description}
              id="item-form-description-textarea"
              onChange={e => set('description', e.target.value)}
              placeholder="Short description shown on the card"
            />
          </Field>

          {/* Icon */}
          <Field label="Icon" error={err('iconEmoji') || serverErrors.icon_emoji || err('iconImage') || serverErrors.icon_image}>
            <div className="flex items-center gap-4 mb-2">
              {/* Without a URL there is no favicon: a workplace shows its first letter instead */}
              {[['favicon', isWorkplace ? 'Letter' : 'Favicon'], ['emoji', 'Emoji'], ['upload', 'Upload']].map(([value, label]) => (
                <label key={value} className="flex items-center gap-1.5 text-xs cursor-pointer text-gray-700 dark:text-gray-300">
                  <input
                    id={`item-form-icon-type-${value}-radio`}
                    type="radio"
                    name="iconType"
                    value={value}
                    checked={form.iconType === value}
                    onChange={() => {
                      set('iconType', value)
                      // Nothing picked yet: open the picker right away so the user can choose one.
                      if (value === 'emoji' && !form.iconEmoji) setEmojiPickerOpen(true)
                      if (value === 'upload' && !uploadedImage) iconFileRef.current?.click()
                    }}
                  />
                  {label}
                </label>
              ))}
              {form.iconType === 'favicon' && !isWorkplace && (iconMatchesSaved || previewKey) && (
                <div className="flex items-center gap-2">
                  {shownIcon
                    ? <img src={shownIcon} alt="App icon" className={`w-6 h-6 rounded-sm object-contain ${form.iconInvertDark ? 'dark:invert' : ''}`} />
                    : <span className="text-xs text-gray-400 dark:text-gray-500">{iconLoading ? 'Loading…' : 'No icon'}</span>}
                  <button
                    type="button"
                    id="item-form-icon-reload-btn"
                    onClick={handleReloadIcon}
                    disabled={iconLoading}
                    title="Load the app icon / favicon again"
                    className="flex items-center gap-1 text-xs px-2 py-1 rounded border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-50"
                  >
                    <span className={`inline-block leading-none ${iconLoading ? 'animate-spin' : ''}`}>↻</span>
                    {iconLoading ? 'Loading…' : 'Reload'}
                  </button>
                </div>
              )}
              {form.iconType === 'emoji' && (
                <button
                  ref={emojiButtonRef}
                  type="button"
                  id="item-form-emoji-btn"
                  onClick={() => setEmojiPickerOpen(o => !o)}
                  aria-haspopup="menu"
                  aria-expanded={emojiPickerOpen}
                  title={form.iconEmoji ? 'Change emoji' : 'Choose emoji'}
                  className={`flex items-center gap-1.5 text-xs px-2 py-1 rounded border text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 ${
                    emojiPickerOpen ? 'border-blue-500 ring-2 ring-blue-500/30' : 'border-gray-300 dark:border-gray-600'
                  }`}
                >
                  {form.iconEmoji
                    ? <span className="text-lg leading-none">{form.iconEmoji}</span>
                    : 'Choose emoji'}
                  <span className="text-gray-400 text-[10px]">▾</span>
                </button>
              )}
              {form.iconType === 'upload' && (
                <div className="flex items-center gap-2">
                  {uploadedImage
                    ? <img src={uploadedImage} alt="Uploaded icon" className={`w-6 h-6 rounded-sm object-contain ${form.iconInvertDark ? 'dark:invert' : ''}`} />
                    : <span className="text-xs text-gray-400 dark:text-gray-500">{iconUpload.loading || (isEdit && item.iconImageId && !savedImage) ? 'Loading…' : 'No image'}</span>}
                  <button
                    type="button"
                    id="item-form-icon-upload-btn"
                    onClick={() => iconFileRef.current?.click()}
                    disabled={iconUpload.loading}
                    title="Upload an image file as icon"
                    className="text-xs px-2 py-1 rounded border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-50"
                  >
                    {uploadedImage ? 'Change image…' : 'Choose image…'}
                  </button>
                </div>
              )}
              <input
                ref={iconFileRef}
                type="file"
                accept={ICON_UPLOAD_ACCEPT}
                id="item-form-icon-file-input"
                onChange={handleIconFile}
                className="hidden"
                aria-label="Icon image file"
              />
            </div>
            {form.iconType !== 'emoji' ? (
              <div className="flex flex-col gap-2">
                {form.iconType === 'favicon' ? (<>
                  <p className="text-xs text-gray-400 dark:text-gray-500">
                    Uses the app icon or favicon of the URL, if available.
                    {!iconMatchesSaved && !previewKey && ' Enter a URL to load its icon.'}
                  </p>
                  {iconMessage && <p className="text-xs text-amber-600 dark:text-amber-400">{iconMessage}</p>}
                </>) : (<>
                  <p className="text-xs text-gray-400 dark:text-gray-500">
                    PNG, JPEG, GIF, WebP, SVG or ICO. Large images are scaled down to {ICON_MAX_PX} px.
                  </p>
                  {iconUpload.error && <p className="text-xs text-red-600">{iconUpload.error}</p>}
                </>)}
                <label className="flex items-center gap-2 text-xs text-gray-700 dark:text-gray-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={form.iconInvertDark}
                    id="item-form-icon-invert-dark-checkbox"
                    onChange={e => set('iconInvertDark', e.target.checked)}
                    className="rounded border-gray-300 dark:border-gray-600 text-blue-600 focus:ring-blue-500"
                  />
                  Invert in dark mode
                </label>
              </div>
            ) : emojiPickerOpen && (
              <EmojiMenu
                anchorRef={emojiButtonRef}
                value={form.iconEmoji}
                onChange={v => { set('iconEmoji', v); setEmojiPickerOpen(false) }}
                onClose={closeEmojiPicker}
              />
            )}
          </Field>
          </>)}

          {/* Switches sheet (zigbee gateways) */}
          {tab === 'switches' && (
          <div id="item-form-switches-sheet" className="flex flex-col gap-3">
            <p className="text-xs text-gray-500 dark:text-gray-400">
              Zigbee2MQTT gateway: the dashboard connects to the WebSocket API at the item URL + <code>/api</code>.
            </p>
            <Field label="Auth token file" error={serverErrors['zigbee.token_file']}>
              <div className="flex items-center gap-1">
                <span className="text-xs text-gray-400 dark:text-gray-500 whitespace-nowrap">secrets/</span>
                <input
                  className={inputClass(serverErrors['zigbee.token_file'])}
                  value={form.mgmtTokenFile}
                  id="item-form-token-file-input"
                  onChange={e => set('mgmtTokenFile', e.target.value)}
                  placeholder="z2m_token  (optional — only if frontend auth_token is set)"
                />
              </div>
            </Field>
            <Field label="Connected devices">
              <p className="text-xs text-gray-400 dark:text-gray-500 mb-2">
                Plugs are connected in the item they power: open a server or workplace
                item and add the plug on its <strong>Switch</strong> sheet.
              </p>
              {isEdit
                ? <ZigbeeSwitchList item={item} readOnly />
                : <p className="text-xs text-gray-400 dark:text-gray-500">Save the gateway first.</p>}
            </Field>
          </div>
          )}

          {/* Switch sheet (servers, workplaces) */}
          {tab === 'switch' && (
            <PowerSwitchSheet
              form={form}
              set={set}
              gateways={gateways.filter(g => g.id !== item?.id)}
              devices={zigbeeDevices}
              blockOff={blockOff}
              onTest={testZigbeeSwitch}
              hookItemId={isEdit && item.powerSwitchConfig ? item.id : null}
              // the test runs with the saved SSH settings, so only when they match the form
              announceItemId={isEdit && item.managementInfo?.type === 'ssh-server'
                && (item.managementInfo.os || 'linux') === form.mgmtOs ? item.id : null}
              token={token}
              errors={{ psGatewayId: err('psGatewayId'), psDevice: err('psDevice') || serverErrors.power_switch, psSchedule: err('psSchedule') }}
            />
          )}

          {/* Remote management sheet */}
          {tab === 'mgmt' && (
          <div id="item-form-mgmt-sheet" className="flex flex-col gap-3">
            <div>
              <p className="text-xs font-medium text-gray-700 dark:text-gray-300 mb-2">Management type</p>
              <div className="flex gap-3">
                {MGMT_TYPES.map(t => {
                  const disabled = t === 'ssh-compose' && sshServers.length === 0
                  return (
                    <label key={t} className={`flex items-center gap-1.5 text-xs cursor-pointer ${disabled ? 'text-gray-400 dark:text-gray-600' : 'text-gray-700 dark:text-gray-300'}`}>
                      <input
                        id={`item-form-mgmt-type-${t}-radio`}
                        type="radio"
                        name="mgmtType"
                        value={t}
                        checked={form.mgmtType === t}
                        onChange={() => set('mgmtType', t)}
                        disabled={disabled}
                      />
                      {t === 'none' ? 'None' : t === 'ssh-server' ? 'SSH server' : 'SSH + Compose'}
                    </label>
                  )
                })}
              </div>
            </div>

            {showSsh && (
              <>
                {showServerPicker ? (
                  <Field label="Server" required error={err('mgmtServerId')}>
                    <select
                      className={inputClass(err('mgmtServerId'))}
                      value={form.mgmtServerId}
                      id="item-form-mgmt-server-select"
                      onChange={e => set('mgmtServerId', e.target.value)}
                    >
                      <option value="">Select a server…</option>
                      {sshServers.map(s => (
                        <option key={s.id} value={s.id}>{s.name}</option>
                      ))}
                    </select>
                  </Field>
                ) : (
                  <>
                    <div className="grid grid-cols-3 gap-3">
                      <div className="col-span-2">
                        <Field label="Host" required error={err('mgmtHost')}>
                          <input
                            className={inputClass(err('mgmtHost'))}
                            value={form.mgmtHost}
                            id="item-form-mgmt-host-input"
                            onChange={e => set('mgmtHost', e.target.value)}
                            placeholder="192.168.1.100"
                          />
                        </Field>
                      </div>
                      <Field label="Port">
                        <input
                          className={inputClass(false)}
                          value={form.mgmtPort}
                          id="item-form-mgmt-port-input"
                          onChange={e => set('mgmtPort', e.target.value)}
                          placeholder="22"
                        />
                      </Field>
                    </div>

                    <Field label="User" required error={err('mgmtUser')}>
                      <input
                        className={inputClass(err('mgmtUser'))}
                        value={form.mgmtUser}
                        id="item-form-mgmt-user-input"
                        onChange={e => set('mgmtUser', e.target.value)}
                        placeholder="pi"
                      />
                    </Field>

                    <Field label={<span className="inline-flex items-center gap-1">SSH key filename <SshKeyInfoPopover /></span>} required error={err('mgmtSshKey') || serverErrors['management.ssh_key']}>
                      <div className="flex items-center gap-1">
                        <span className="text-xs text-gray-400 dark:text-gray-500 whitespace-nowrap">secrets/</span>
                        <input
                          className={inputClass(err('mgmtSshKey') || serverErrors['management.ssh_key'])}
                          value={form.mgmtSshKey}
                          id="item-form-mgmt-ssh-key-input"
                          onChange={e => set('mgmtSshKey', e.target.value)}
                          placeholder="rpi_home_key"
                        />
                      </div>
                      <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">
                        File must exist in <code>config/secrets/</code> on the host.
                      </p>
                    </Field>

                    <Field label="Operating system">
                      <select
                        className={inputClass(false)}
                        value={form.mgmtOs}
                        id="item-form-mgmt-os-select"
                        onChange={e => set('mgmtOs', e.target.value)}
                      >
                        {OS_OPTIONS.map(os => (
                          <option key={os} value={os}>{OS_LABELS[os]}</option>
                        ))}
                      </select>
                    </Field>

                    <label className="flex items-center gap-2 text-xs text-gray-700 dark:text-gray-300 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={form.mgmtAllowReboot}
                        id="item-form-mgmt-allow-reboot-checkbox"
                        onChange={e => set('mgmtAllowReboot', e.target.checked)}
                        className="rounded border-gray-300 dark:border-gray-600 text-blue-600 focus:ring-blue-500"
                      />
                      Allow server reboot
                    </label>
                  </>
                )}

                {showComposeFields && (
                  <>
                    <Field label="Compose directory" required error={err('mgmtComposeDir') || serverErrors['management.compose_dir']}>
                      <input
                        className={inputClass(err('mgmtComposeDir') || serverErrors['management.compose_dir'])}
                        value={form.mgmtComposeDir}
                        id="item-form-mgmt-compose-dir-input"
                        onChange={e => set('mgmtComposeDir', e.target.value)}
                        placeholder="/home/pi/apps/my-api"
                      />
                    </Field>
                    <Field label="Compose file">
                      <input
                        className={inputClass(false)}
                        value={form.mgmtComposeFile}
                        id="item-form-mgmt-compose-file-input"
                        onChange={e => set('mgmtComposeFile', e.target.value)}
                        placeholder="docker-compose-zigbee.yml  (optional — omit to use default)"
                      />
                    </Field>
                    <Field label="Service name">
                      <input
                        className={inputClass(false)}
                        value={form.mgmtComposeService}
                        id="item-form-mgmt-compose-service-input"
                        onChange={e => set('mgmtComposeService', e.target.value)}
                        placeholder="api  (optional — omit to restart all services)"
                      />
                    </Field>
                  </>
                )}
              </>
            )}
          </div>
          )}

          {/* Monitoring sheet (SSH servers only) */}
          {tab === 'monitoring' && (
          <div id="item-form-monitoring-sheet" className="flex flex-col gap-4">
            <div className="grid grid-cols-3 gap-3">
              <Field label="Check every (s)" error={errors.mgmtCheckInterval || serverErrors['management.check_interval']}>
                <input
                  className={inputClass(errors.mgmtCheckInterval || serverErrors['management.check_interval'])}
                  type="number"
                  min="10"
                  value={form.mgmtCheckInterval}
                  id="item-form-monitoring-check-interval-input"
                  onChange={e => set('mgmtCheckInterval', e.target.value)}
                  placeholder="60"
                />
              </Field>
              <Field label="CPU warning ≥ %" error={errors.mgmtCpuWarning || serverErrors['management.cpu_warning']}>
                <input
                  className={inputClass(errors.mgmtCpuWarning || serverErrors['management.cpu_warning'])}
                  type="number"
                  min="1"
                  max="100"
                  value={form.mgmtCpuWarning}
                  id="item-form-monitoring-cpu-warning-input"
                  onChange={e => set('mgmtCpuWarning', e.target.value)}
                  placeholder="off"
                />
              </Field>
              <Field label="Memory warning ≥ %" error={errors.mgmtMemoryWarning || serverErrors['management.memory_warning']}>
                <input
                  className={inputClass(errors.mgmtMemoryWarning || serverErrors['management.memory_warning'])}
                  type="number"
                  min="1"
                  max="100"
                  value={form.mgmtMemoryWarning}
                  id="item-form-monitoring-memory-warning-input"
                  onChange={e => set('mgmtMemoryWarning', e.target.value)}
                  placeholder="off"
                />
              </Field>
            </div>
            <p className="text-xs text-gray-400 dark:text-gray-500 -mt-1">
              Leave a warning empty to disable it. The server is only checked in the background when at least one warning is set.
            </p>

            <StorageWarningsEditor
              rows={form.mgmtStorageWarnings}
              onChange={rows => set('mgmtStorageWarnings', rows)}
              knownMounts={knownMounts}
              error={errors.mgmtStorageWarnings || serverErrors['management.storage_warnings']}
            />

            <StorageMonitoringEditor
              rows={form.mgmtStorageMonitoring}
              onChange={rows => set('mgmtStorageMonitoring', rows)}
              error={errors.mgmtStorageMonitoring || serverErrors['management.storage_monitoring']}
            />
          </div>
          )}

          {/* Security sheet: sources of the security logging */}
          {tab === 'security' && (
          <div id="item-form-security-sheet" className="flex flex-col gap-4">
            <Field label="Security log sources">
              <SecuritySourcesField token={token} value={form.securitySources} onChange={v => set('securitySources', v)}
                error={err('securitySources') || serverErrors.security_sources} inputClassName={inputClass(err('securitySources') || serverErrors.security_sources)} />
            </Field>
          </div>
          )}
        </form>

        {/* Footer */}
        <div id="item-form-footer" className="flex items-center gap-2 px-4 py-3 border-t border-gray-200 dark:border-gray-700">
          {/* Phones: icons instead of text (the label stays as tooltip and accessible name) */}
          {isEdit && onDelete && (
            <DeleteButton
              id="item-form-delete-btn"
              item={item}
              title="Delete"
              onDelete={async id => { await onDelete(id); onClose() }}
              className={`${FOOTER_BUTTON} border border-red-300 dark:border-red-800 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950`}
            >
              <FooterLabel icon={ICONS.trash} text="Delete" />
            </DeleteButton>
          )}
          {isEdit && (
            <button
              type="button"
              id="item-form-save-copy-btn"
              onClick={handleSaveAsCopy}
              disabled={loading}
              title="Save as copy"
              aria-label="Save as copy"
              className={`${FOOTER_BUTTON} border border-gray-300 dark:border-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700`}
            >
              <FooterLabel icon={ICONS.copy} text="Save as copy" />
            </button>
          )}
          <span className="flex-1" />
          <button
            type="button"
            id="item-form-cancel-btn"
            onClick={onClose}
            title="Cancel"
            aria-label="Cancel"
            className={`${FOOTER_BUTTON} border border-gray-300 dark:border-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700`}
          >
            <FooterLabel icon={ICONS.cancel} text="Cancel" />
          </button>
          <button
            id="item-form-save-btn"
            onClick={handleSubmit}
            disabled={loading}
            title={isEdit ? 'Save changes' : 'Add item'}
            aria-label={isEdit ? 'Save changes' : 'Add item'}
            className={`${FOOTER_BUTTON} bg-blue-600 text-white hover:bg-blue-700`}
          >
            {loading
              ? <FooterLabel icon={<span className="leading-none">…</span>} text="Saving…" />
              : <FooterLabel icon={isEdit ? ICONS.save : ICONS.add} text={isEdit ? 'Save changes' : 'Add item'} />}
          </button>
        </div>
      </div>
    </div>
  )
}

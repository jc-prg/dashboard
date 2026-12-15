import { useState } from 'react'
import { OS_LABELS } from '../data/osOptions'

const SMALL_BUTTON = 'text-xs px-2 py-1 rounded border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-40'
const SELECT = 'text-xs px-2 py-1 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-800 dark:text-gray-200'

export const WARNING_MINUTES = [1, 2, 3, 4, 5]
const DESKTOP = { linux: 'GNOME desktop', macos: 'macOS desktop' }

// Downloads install.sh / uninstall.sh for the OS (needs the Basic auth header, so no plain link)
async function downloadSetup(os, token, kind = 'install') {
  const res = await fetch(`api/shutdown-setup/${os}${kind === 'install' ? '' : `/${kind}`}`, { headers: { Authorization: `Basic ${token}` } })
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`)
  const url = URL.createObjectURL(await res.blob())
  const a = document.createElement('a')
  a.href = url
  a.download = `${kind}.sh`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

// Switch sheet of an ssh-server: lead time of the announced shutdown, install.sh / uninstall.sh download and a test.
// testItemId: the saved item (null while the item or its SSH management is not saved yet).
export default function ShutdownAnnouncePanel({ os, user, value, onChange, testItemId, token }) {
  const [busy, setBusy] = useState(null) // 'download' | 'test'
  const [result, setResult] = useState(null) // { msg, isError }

  if (os === 'windows') {
    return (
      <div id="item-form-switch-announce" className="flex flex-col gap-2 border-t border-gray-200 dark:border-gray-700 pt-3">
        <span className="text-xs font-medium text-gray-700 dark:text-gray-300">Shutdown announcement</span>
        <p className="text-xs text-gray-500 dark:text-gray-400">Windows servers are shut down without an announcement.</p>
      </div>
    )
  }

  async function run(kind, fn) {
    setBusy(kind)
    setResult(null)
    try {
      const msg = await fn()
      if (msg) setResult({ msg, isError: false })
    } catch (err) {
      setResult({ msg: err.message, isError: true })
    } finally {
      setBusy(null)
    }
  }

  async function test() {
    const res = await fetch(`api/items/${testItemId}/shutdown-test`, { method: 'POST', headers: { Authorization: `Basic ${token}` } })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(body.error || `Test failed (HTTP ${res.status})`)
    return `Test sent: ${body.output}`
  }

  const label = OS_LABELS[os] || os
  return (
    <div id="item-form-switch-announce" className="flex flex-col gap-2 border-t border-gray-200 dark:border-gray-700 pt-3">
      <span className="text-xs font-medium text-gray-700 dark:text-gray-300">Shutdown announcement</span>
      <p className="text-xs text-gray-500 dark:text-gray-400">
        Before switching off, logged-in users get a message on their terminals and a dialog on the {DESKTOP[os]} and
        can cancel the shutdown; the power then stays on. With nobody logged in the server shuts down at once.
      </p>
      <label className="flex items-center gap-2 text-xs text-gray-700 dark:text-gray-300">
        Lead time
        <select
          id="item-form-switch-warning-select"
          className={SELECT}
          value={value}
          onChange={e => onChange(e.target.value)}
          aria-label="Lead time"
        >
          {WARNING_MINUTES.map(m => <option key={m} value={String(m)}>{m} min</option>)}
        </select>
      </label>

      <ol id="item-form-switch-announce-steps" className="list-decimal pl-4 text-xs text-gray-500 dark:text-gray-400 space-y-1">
        <li>
          Download <code className="font-mono">install.sh</code> for {label} (OS from the Remote Mgmt. sheet).
        </li>
        <li>
          Copy it to the server and run it there as the SSH user{user ? <> <code className="font-mono">{user}</code></> : ''}:{' '}
          <code className="font-mono">sh install.sh</code>. It asks for the sudo password once.
        </li>
        <li>
          Log in at the {DESKTOP[os]} as the same user and press <strong>Test announcement</strong> (no shutdown).
          {os === 'macos' && <> On the Mac, allow &quot;sshd-keygen-wrapper wants to control System Events&quot;.</>}
        </li>
      </ol>
      <p className="text-xs text-gray-400 dark:text-gray-500">
        Terminal users cancel with <code className="font-mono">touch /tmp/dashboard-shutdown.cancel</code>.
        To undo the setup, run <code className="font-mono">sh uninstall.sh</code> on the server: it removes the sudoers
        rule{os === 'linux' ? ' and zenity, if install.sh installed it' : ''}. Without the rule the server cannot be shut
        down from the dashboard, so its plug stays on.
      </p>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          id="item-form-switch-setup-download-btn"
          className={SMALL_BUTTON}
          disabled={busy != null}
          onClick={() => run('download', () => downloadSetup(os, token))}
        >
          Download install.sh ({label})
        </button>
        <button
          type="button"
          id="item-form-switch-uninstall-download-btn"
          className={SMALL_BUTTON}
          disabled={busy != null}
          onClick={() => run('download', () => downloadSetup(os, token, 'uninstall'))}
        >
          Download uninstall.sh ({label})
        </button>
        <button
          type="button"
          id="item-form-switch-announce-test-btn"
          className={SMALL_BUTTON}
          disabled={busy != null || !testItemId}
          title={testItemId ? undefined : 'Save the item first'}
          onClick={() => run('test', test)}
        >
          {busy === 'test' ? 'Testing… (up to 15 s)' : 'Test announcement'}
        </button>
      </div>
      {result && (
        <p id="item-form-switch-announce-result" className={`text-xs ${result.isError ? 'text-red-600 dark:text-red-400' : 'text-green-700 dark:text-green-400'}`}>
          {result.msg}
        </p>
      )}
    </div>
  )
}

'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')
const {
  SCRIPT, parseStatus, describeStatus, cancelledBy, warningMinutes, supportsAnnouncement, setupScript,
} = require('../shutdownAnnounce')

describe('helpers', () => {
  it('parses the status lines of the script', () => {
    const s = parseStatus('noise\nusers: jean \ngui: dialog shown (jean, wayland)\nconsole: announced\nresult: cancelled (desktop)')
    expect(s).toEqual({ users: 'jean', gui: ['dialog shown (jean, wayland)'], console: 'announced', result: 'cancelled (desktop)' })
    expect(describeStatus(s)).toBe('desktop: dialog shown (jean, wayland); terminals: announced')
    expect(cancelledBy(s)).toBe('desktop')
    expect(describeStatus(parseStatus('users: none\nresult: shutdown'))).toBe('nobody logged in')
  })

  it('uses 1 minute unless 1–5 minutes are configured', () => {
    expect(warningMinutes({ power_switch: {} })).toBe(1)
    expect(warningMinutes({ power_switch: { shutdown_warning: 4 } })).toBe(4)
    expect(warningMinutes({ power_switch: { shutdown_warning: 9 } })).toBe(1)
  })

  it('announces on linux and macos only', () => {
    expect(supportsAnnouncement(undefined)).toBe(true)
    expect(supportsAnnouncement('macos')).toBe(true)
    expect(supportsAnnouncement('windows')).toBe(false)
    expect(setupScript('linux')).toMatch(/sudoers/)
    expect(setupScript('macos')).toMatch(/System Events/)
    expect(setupScript('../etc/passwd')).toBeNull()
    expect(setupScript('linux', 'uninstall')).toMatch(/dashboard-installed: zenity/)
    expect(setupScript('macos', 'uninstall')).toMatch(/dashboard-created/)
    expect(setupScript('linux', '../announce')).toBeNull()
  })
})

// Runs announce.sh like the backend does (sh -s, script on stdin) with stubbed system commands
describe('announce.sh', () => {
  let dir, bin, log, cancelFile

  function stub(name, body) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  }

  function run(args, extraEnv = {}) {
    return new Promise(resolve => {
      const child = spawn('sh', ['-s', '--', ...args], {
        env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, DASHBOARD_CANCEL_FILE: cancelFile, ...extraEnv },
      })
      let stdout = ''
      child.stdout.on('data', d => { stdout += d })
      child.on('close', code => resolve({ code, stdout, log: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '' }))
      child.stdin.end(SCRIPT)
    })
  }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'announce-'))
    bin = path.join(dir, 'bin')
    fs.mkdirSync(bin)
    log = path.join(dir, 'log')
    cancelFile = path.join(dir, 'cancel')
    stub('uname', 'echo Linux')
    stub('sudo', `[ "$2" = wall ] && exit 1\necho "sudo $*" >> ${log}`) // no root wall: falls back to plain wall
    stub('wall', `cat >> ${log}`)
    stub('loginctl', 'exit 0') // no logind sessions
    stub('who', 'exit 0')
    stub('zenity', 'exit 1')
  })

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('shuts down right away when nobody is logged in', async () => {
    const r = await run(['60'])
    expect(r.code).toBe(0)
    expect(r.stdout).toMatch(/users: none/)
    expect(r.log).toMatch(/sudo -n shutdown -h now/)
    expect(r.log).not.toMatch(/Dashboard/)
  })

  it('announces on terminals and shuts down after the lead time', async () => {
    stub('who', "echo 'jean pts/0 2026-12-14 10:00'")
    const r = await run(['2'])
    expect(r.code).toBe(0)
    expect(r.stdout).toMatch(/console: announced/)
    expect(r.stdout).toMatch(/gui: no desktop session/)
    expect(r.log).toMatch(/shut down in 1 minute.*touch .*cancel/)
    expect(r.log).toMatch(/sudo -n shutdown -h now/)
  }, 10000)

  it('is cancelled from a terminal with the cancel file', async () => {
    stub('who', "echo 'jean pts/0 2026-12-14 10:00'")
    const p = run(['30'])
    await new Promise(r => setTimeout(r, 1500))
    fs.writeFileSync(cancelFile, '')
    const r = await p
    expect(r.code).toBe(3)
    expect(r.stdout).toMatch(/result: cancelled \(terminal\)/)
    expect(r.log).toMatch(/shutdown cancelled/)
    expect(r.log).not.toMatch(/sudo -n shutdown/)
  }, 10000)

  describe('desktop dialog (GNOME)', () => {
    beforeEach(() => {
      const uid = process.getuid()
      stub('loginctl', `case "$1" in
  list-sessions) echo " 2 ${uid} jean seat0 tty2" ;;
  show-session) case "$*" in *Display*) echo ":0" ;; *) printf 'Class=user\\nType=x11\\nUser=${uid}\\nTTY=tty2\\nState=active\\n' ;; esac ;;
esac`)
    })

    it('is cancelled by the user in the dialog', async () => {
      stub('zenity', `echo "$*" >> ${log}\nsleep 1\necho "Cancel shutdown"\nexit 1`)
      const r = await run(['30'])
      expect(r.code).toBe(3)
      expect(r.stdout).toMatch(/gui: dialog shown \(.*x11\)/)
      expect(r.stdout).toMatch(/result: cancelled \(desktop\)/)
      expect(r.log).toMatch(/--timeout=30/)
      expect(r.log).not.toMatch(/sudo -n shutdown/)
    }, 10000)

    it('shuts down at once with "Shut down now"', async () => {
      stub('zenity', 'sleep 1\necho "Shut down now"\nexit 1')
      const r = await run(['30'])
      expect(r.code).toBe(0)
      expect(r.log).toMatch(/sudo -n shutdown -h now/)
    }, 10000)

    it('falls back to terminals when the dialog cannot be shown', async () => {
      stub('zenity', 'echo "cannot open display" >&2\nexit 1')
      const r = await run(['2'])
      expect(r.code).toBe(0)
      expect(r.stdout).toMatch(/gui: cannot open display/)
      expect(r.log).toMatch(/sudo -n shutdown -h now/)
    }, 10000)

    it('never shuts down in test mode', async () => {
      stub('zenity', 'sleep 3\nexit 5')
      const r = await run(['2', 'test'])
      expect(r.code).toBe(0)
      expect(r.stdout).toMatch(/result: test-done/)
      expect(r.log).toMatch(/TEST/)
      expect(r.log).not.toMatch(/sudo -n shutdown/)
    }, 10000)
  })
})

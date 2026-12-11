'use strict'

jest.mock('../ssh')
jest.mock('../config')
jest.mock('../healthcheck')

const fs = require('fs')
const os = require('os')
const path = require('path')
const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'server-details-'))
process.env.SERVER_DETAILS_FILE = path.join(stateDir, 'server-details.json')
afterAll(() => {
  delete process.env.SERVER_DETAILS_FILE
  fs.rmSync(stateDir, { recursive: true, force: true })
})

const { computeWarnings, getWarnings, fetchServerDetails, isDue } = require('../serverDetails')
const { runSshCommand } = require('../ssh')
const { getStatus } = require('../healthcheck')

describe('last known details', () => {
  function load() {
    let mod
    jest.isolateModules(() => { mod = require('../serverDetails') })
    return mod
  }
  const item = { id: 'mac', management: { type: 'ssh-server', host: 'h', user: 'u', ssh_key: 'k', storage_warnings: [{ mount: '/', percent: 90 }] } }

  beforeEach(() => {
    fs.rmSync(process.env.SERVER_DETAILS_FILE, { force: true })
    getStatus.mockReturnValue({ status: 'online' })
  })
  afterAll(() => getStatus.mockReset())

  it('stores fetched details and serves them after a restart while the server is offline', async () => {
    runSshCommand.mockResolvedValue({ stdout: 'STORAGE:/=91%|10G|11G\nCPU:5\n' })
    const online = await load().getServerDetails(item)
    expect(online).toMatchObject({ cpuUsage: '5.0%', warnings: [expect.objectContaining({ type: 'storage' })] })
    expect(online.offline).toBeUndefined()

    runSshCommand.mockClear()
    getStatus.mockReturnValue({ status: 'offline' })
    const offline = await load().getServerDetails(item)
    expect(runSshCommand).not.toHaveBeenCalled()
    expect(offline).toMatchObject({
      offline: true,
      cpuUsage: '5.0%',
      fetchedAt: online.fetchedAt,
      warnings: [expect.objectContaining({ type: 'storage', mount: '/' })],
    })
  })

  it('falls back to the last known details when the SSH fetch fails', async () => {
    runSshCommand.mockResolvedValue({ stdout: 'CPU:7\n' })
    await load().getServerDetails(item)
    // after a restart, once the saved values are due again, the server is not reachable over SSH
    const saved = JSON.parse(fs.readFileSync(process.env.SERVER_DETAILS_FILE, 'utf8'))
    saved.mac.fetchedAt = new Date(Date.now() - 120_000).toISOString()
    fs.writeFileSync(process.env.SERVER_DETAILS_FILE, JSON.stringify(saved))
    runSshCommand.mockRejectedValue(new Error('connect ETIMEDOUT'))
    const mod = load()
    await expect(mod.getServerDetails(item)).resolves.toMatchObject({ stale: true, error: 'connect ETIMEDOUT', cpuUsage: '7.0%' })
    await expect(mod.getServerDetails({ ...item, id: 'unknown' })).rejects.toThrow('ETIMEDOUT')
  })

  it('keeps the warnings for the tiles after a restart', async () => {
    runSshCommand.mockResolvedValue({ stdout: 'STORAGE:/=91%|10G|11G\n' })
    await load().getServerDetails(item)
    const restarted = load()
    expect(restarted.getWarnings(item)).toEqual([expect.objectContaining({ type: 'storage', mount: '/', usedPercent: 91 })])
    // the saved values are refreshed on the normal schedule
    expect(restarted.isDue(item)).toBe(false)
    expect(restarted.isDue(item, Date.now() + 61_000)).toBe(true)
  })

  it('throws when the server is offline and nothing is known', async () => {
    getStatus.mockReturnValue({ status: 'offline' })
    await expect(load().getServerDetails(item)).rejects.toThrow('offline')
  })

  it('prunes details of deleted items', async () => {
    runSshCommand.mockResolvedValue({ stdout: 'CPU:1\n' })
    const mod = load()
    await mod.getServerDetails(item)
    mod.pruneServerDetails(['other'])
    expect(JSON.parse(fs.readFileSync(process.env.SERVER_DETAILS_FILE, 'utf8'))).toEqual({})
  })
})

const details = {
  storageList: [
    { mount: '/', value: '92%|40G' },
    { mount: '/data', value: '50%|1.2T' },
    { mount: '/boot', value: '99%|200M' },
  ],
}

function server(storage_warnings) {
  return { id: 'srv', management: { type: 'ssh-server', host: 'h', user: 'u', ssh_key: 'k', storage_warnings } }
}

describe('computeWarnings', () => {
  it('warns when usage reaches the threshold', () => {
    const warnings = computeWarnings(server([{ mount: '/', percent: 92 }]), details)
    expect(warnings).toEqual([
      expect.objectContaining({ type: 'storage', mount: '/', usedPercent: 92, threshold: 92 }),
    ])
  })

  it('does not warn below the threshold', () => {
    expect(computeWarnings(server([{ mount: '/data', percent: 80 }]), details)).toEqual([])
  })

  it('ignores mounts without a threshold', () => {
    // /boot is at 99% but has no definition
    expect(computeWarnings(server([{ mount: '/', percent: 95 }]), details)).toEqual([])
  })

  it('ignores thresholds for mounts the server does not report', () => {
    expect(computeWarnings(server([{ mount: '/missing', percent: 1 }]), details)).toEqual([])
  })

  it('returns nothing without details or thresholds', () => {
    expect(computeWarnings(server([{ mount: '/', percent: 50 }]), undefined)).toEqual([])
    expect(computeWarnings(server(undefined), details)).toEqual([])
  })
})

describe('getWarnings', () => {
  it('uses cached details and current thresholds', async () => {
    runSshCommand.mockResolvedValue({ stdout: 'STORAGE:/=91%|10G\n' })
    await fetchServerDetails(server([]))
    expect(getWarnings(server([{ mount: '/', percent: 90 }]))).toHaveLength(1)
    expect(getWarnings(server([{ mount: '/', percent: 95 }]))).toHaveLength(0)
  })

  it('returns nothing for non-server items', () => {
    expect(getWarnings({ id: 'x', management: { type: 'ssh-compose' } })).toEqual([])
  })
})

describe('cpu and memory warnings', () => {
  const usage = { cpuUsage: '85.4%', memUsed: '7000MB', memTotal: '8000MB', storageList: [] }
  const withMgmt = (extra) => ({ id: 'srv', management: { type: 'ssh-server', ...extra } })

  it('warns on high CPU usage', () => {
    expect(computeWarnings(withMgmt({ cpu_warning: 80 }), usage)).toEqual([
      expect.objectContaining({ type: 'cpu', usedPercent: 85, threshold: 80 }),
    ])
  })

  it('warns on high memory usage', () => {
    // 7000 / 8000 = 88%
    expect(computeWarnings(withMgmt({ memory_warning: 88 }), usage)).toEqual([
      expect.objectContaining({ type: 'memory', usedPercent: 88, threshold: 88 }),
    ])
  })

  it('does not warn below thresholds or without thresholds', () => {
    expect(computeWarnings(withMgmt({ cpu_warning: 90, memory_warning: 95 }), usage)).toEqual([])
    expect(computeWarnings(withMgmt({}), usage)).toEqual([])
  })

  it('ignores missing values', () => {
    expect(computeWarnings(withMgmt({ cpu_warning: 1, memory_warning: 1 }), { storageList: [] })).toEqual([])
  })
})

describe('isDue', () => {
  it('uses check_interval, defaulting to 60s', async () => {
    runSshCommand.mockResolvedValue({ stdout: '' })
    const item = { id: 'due', management: { type: 'ssh-server' } }
    expect(isDue(item)).toBe(true)
    await fetchServerDetails(item)
    const now = Date.now()
    expect(isDue(item, now + 30_000)).toBe(false)
    expect(isDue(item, now + 61_000)).toBe(true)
    const slow = { id: 'due', management: { type: 'ssh-server', check_interval: 300 } }
    expect(isDue(slow, now + 61_000)).toBe(false)
  })
})

describe('fetchComposeStorage', () => {
  const { fetchComposeStorage } = require('../serverDetails')
  const srv = { id: 'srv', management: { type: 'ssh-server', host: 'h', port: 2222, user: 'u', ssh_key: 'k' } }
  const app = (id, compose_dir = '/opt/app') => ({ id, management: { type: 'ssh-compose', server_id: 'srv', compose_dir } })

  beforeEach(() => runSshCommand.mockReset())

  it('runs du on the compose dir with the server credentials', async () => {
    runSshCommand.mockResolvedValue({ stdout: '1.5G\n', stderr: '', code: 0 })
    const result = await fetchComposeStorage(app('cs1'), [srv])
    expect(result.usedStorage).toBe('1.5G')
    expect(runSshCommand).toHaveBeenCalledWith(expect.objectContaining({
      host: 'h', port: 2222, user: 'u', keyPath: 'k',
      command: expect.stringContaining("du -sh -- '/opt/app'"),
    }))
  })

  it('caches results until the compose dir changes', async () => {
    runSshCommand.mockResolvedValue({ stdout: '10M', stderr: '', code: 0 })
    await fetchComposeStorage(app('cs2'), [srv])
    await fetchComposeStorage(app('cs2'), [srv])
    expect(runSshCommand).toHaveBeenCalledTimes(1)
    await fetchComposeStorage(app('cs2', '/opt/other'), [srv])
    expect(runSshCommand).toHaveBeenCalledTimes(2)
  })

  it('throws when the referenced server is missing', async () => {
    await expect(fetchComposeStorage(app('cs3'), [])).rejects.toThrow('not found')
  })

  it('throws when du prints nothing', async () => {
    runSshCommand.mockResolvedValue({ stdout: '', stderr: '', code: 1 })
    await expect(fetchComposeStorage(app('cs4'), [srv])).rejects.toThrow('Could not determine')
  })
})

describe('storage monitoring', () => {
  const { buildPathUsageCommand, parsePathUsage, needsWarningPoll } = require('../serverDetails')
  const GB = 1024 ** 3
  function monitored(storage_monitoring, id = 'mon') {
    return { id, management: { type: 'ssh-server', host: 'h', user: 'u', ssh_key: 'k', storage_monitoring } }
  }

  it('warns when the usage within a path reaches max_gb', () => {
    const d = { pathUsage: [{ path: '/srv/data', usedBytes: 55 * GB }, { path: '/var/log', usedBytes: 1 * GB }] }
    expect(computeWarnings(monitored([{ path: '/srv/data', max_gb: 50 }, { path: '/var/log', max_gb: 2 }]), d)).toEqual([
      expect.objectContaining({ type: 'path', path: '/srv/data', usedGb: 55, threshold: 50 }),
    ])
    expect(computeWarnings(monitored([{ path: '/missing', max_gb: 1 }]), d)).toEqual([])
    // Without a limit the path is only measured
    expect(computeWarnings(monitored([{ path: '/srv/data' }]), d)).toEqual([])
  })

  it('builds quoted du / PowerShell commands', () => {
    // -L follows symlinks; du itself skips cycles
    expect(buildPathUsageCommand(['/srv/my data'], 'linux')).toContain(`du -kL -d 1 -- '/srv/my data'`)
    const ps = buildPathUsageCommand(['D:\\Backups'], 'windows')
    expect(ps).toContain(`DS 'D:\\Backups'`)
    // The script is passed in double quotes, so it must not contain any itself
    expect(ps.slice('powershell -NoProfile -Command "'.length, -1)).not.toContain('"')
  })

  it('parses du output with the subdirectories, largest first, and the files as the rest', () => {
    const out = "DU:/srv/\n4\t/srv/empty\n2048\t/srv/docker\n1\t/srv/a=b\n2060\t/srv/\nDUEND\n" +
      'DU:/missing\nDUEND\nnoise\n'
    expect(parsePathUsage(out)).toEqual([{
      path: '/srv/',
      usedBytes: 2060 * 1024,
      children: [
        { name: 'docker', usedBytes: 2048 * 1024 },
        { name: 'empty', usedBytes: 4 * 1024 },
        { name: 'a=b', usedBytes: 1024 },
      ],
      others: null,
      filesBytes: 7 * 1024,
    }])
  })

  it('parses the PATH/SUB lines of the Windows script', () => {
    const out = 'PATH:C:\\Data=350\r\nFILES:C:\\Data=50\r\nSUB:C:\\Data|logs=200\r\nSUB:C:\\Data|x=y=100\r\nPATH:D:\\file.bin=5\r\n'
    expect(parsePathUsage(out)).toEqual([
      { path: 'C:\\Data', usedBytes: 350, children: [{ name: 'logs', usedBytes: 200 }, { name: 'x=y', usedBytes: 100 }], others: null, filesBytes: 50 },
      { path: 'D:\\file.bin', usedBytes: 5, children: [], others: null, filesBytes: 5 },
    ])
  })

  it('keeps the 30 largest entries and sums up the rest', () => {
    const rows = Array.from({ length: 35 }, (_, i) => `${i + 1}\t/d/e${i + 1}`).join('\n')
    const [entry] = parsePathUsage(`DU:/d\n${rows}\n999\t/d\nDUEND\n`)
    expect(entry.children).toHaveLength(30)
    expect(entry.children[0]).toEqual({ name: 'e35', usedBytes: 35 * 1024 })
    expect(entry.others).toEqual({ count: 5, usedBytes: (1 + 2 + 3 + 4 + 5) * 1024 })
    // Files = total minus all subdirectories, including the ones summed up in others
    expect(entry.filesBytes).toBe((999 - 35 * 36 / 2) * 1024)
  })

  it('measures paths with a second SSH call and caches the result', async () => {
    runSshCommand.mockReset()
    runSshCommand
      .mockResolvedValueOnce({ stdout: 'STORAGE:/=10%|1G\n' })
      .mockResolvedValueOnce({ stdout: `DU:/srv\n${3 * 1024 * 1024}\t/srv/data\n${3 * 1024 * 1024}\t/srv\nDUEND\n` })
      .mockResolvedValueOnce({ stdout: 'STORAGE:/=10%|1G\n' })
    const item = monitored([{ path: '/srv', max_gb: 2 }], 'mon-cache')
    const first = await fetchServerDetails(item, { force: true })
    expect(first.pathUsage).toEqual([{ path: '/srv', usedBytes: 3 * GB, children: [{ name: 'data', usedBytes: 3 * GB }], others: null, filesBytes: 0 }])
    const second = await fetchServerDetails(item, { force: true })
    expect(second.pathUsage).toEqual(first.pathUsage)
    expect(runSshCommand).toHaveBeenCalledTimes(3) // du not repeated within the TTL
    expect(getWarnings(item)).toEqual([expect.objectContaining({ type: 'path', path: '/srv' })])
  })

  it('keeps details working when measuring fails', async () => {
    runSshCommand.mockReset()
    runSshCommand
      .mockResolvedValueOnce({ stdout: 'STORAGE:/=10%|1G\n' })
      .mockRejectedValueOnce(new Error('timeout'))
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const d = await fetchServerDetails(monitored([{ path: '/srv', max_gb: 2 }], 'mon-fail'), { force: true })
    expect(d.pathUsage).toEqual([])
    expect(d.storageList).toHaveLength(1)
    warn.mockRestore()
  })

  it('makes the server polled in the background', () => {
    expect(needsWarningPoll(monitored([{ path: '/srv', max_gb: 1 }]))).toBe(true)
    expect(needsWarningPoll(monitored([]))).toBe(false)
    expect(needsWarningPoll(monitored([{ path: '/srv' }]))).toBe(false)
  })
})

describe('operating systems', () => {
  const { buildServerCommand, parseOutput, buildPathUsageCommand } = require('../serverDetails')

  it('picks the command per os (linux is the default)', () => {
    expect(buildServerCommand('linux')).toContain('/proc/meminfo')
    expect(buildServerCommand(undefined)).toContain('/proc/meminfo')
    expect(buildServerCommand('windows')).toMatch(/^powershell /)
    const mac = buildServerCommand('macos')
    expect(mac).toContain('sw_vers')
    expect(mac).toContain('vm_stat')
    expect(mac).toContain('kern.boottime')
    expect(mac).not.toContain('/proc/')
  })

  it('reports macOS storage per disk, not per mount point', () => {
    const fs = require('fs')
    const os = require('os')
    const path = require('path')
    const { execFileSync } = require('child_process')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-df-'))
    try {
      fs.writeFileSync(path.join(dir, 'df'), [
        '#!/bin/sh',
        "cat <<'X'",
        'Filesystem     1024-blocks      Used Available Capacity  Mounted on',
        '/dev/disk3s1s1   482797652  10456232 230145024     5%    /',
        'devfs                  204       204         0   100%    /dev',
        '/dev/disk3s6     482797652   2097172 230145024     1%    /System/Volumes/VM',
        '/dev/disk1s2        512000      6248    490960     2%    /System/Volumes/xarts',
        '/dev/disk3s5     482797652 232134560 230145024    51%    /System/Volumes/Data',
        'map auto_home            0         0         0   100%    /System/Volumes/Data/home',
        '/dev/disk5s1    1953309696 523313152 1429996544    27%    /Volumes/My Disk',
        '/dev/disk5s2     100000000  50000000  50000000    50%    /Volumes/Other',
        'X',
        '',
      ].join('\n'), { mode: 0o755 })
      const cmd = buildServerCommand('macos')
      const dfCmd = cmd.slice(cmd.indexOf('df -kP'), cmd.indexOf('; top -l'))
      const out = execFileSync('sh', ['-c', dfCmd], {
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, LC_ALL: 'C' },
      }).toString()
      expect(parseOutput(out).storageList).toEqual([
        // APFS container disk3: all volumes share size and free space → counted once
        { mount: '/', value: '53%|241G|460G' },
        // disk1 has only /System/Volumes mounts (iBoot container) → skipped
        // disk5: two partitions → added up, named after the first mount point
        { mount: '/Volumes/My Disk', value: '28%|547G|1.9T' },
      ])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('measures macOS paths with BSD du', () => {
    expect(buildPathUsageCommand(['/Users/me/data'], 'macos')).toContain(`du -kL -d 1 -- '/Users/me/data'`)
  })

  it('parses the macOS output, also mount points with spaces', () => {
    const out = [
      'DISTRO:macOS 14.5',
      'KERNEL:23.5.0',
      'STORAGE:/=5%|9.7G|460G',
      'STORAGE:/Volumes/My Disk=27%|511M|1.9G',
      'CPU:15.8',
      'MEM_USED:11694MB',
      'MEM_TOTAL:16384MB',
      'STARTED:2023-11-14 23:13:20',
    ].join('\n')
    expect(parseOutput(out)).toEqual({
      distro: 'macOS 14.5',
      kernel: '23.5.0',
      storageList: [
        { mount: '/', value: '5%|9.7G|460G' },
        { mount: '/Volumes/My Disk', value: '27%|511M|1.9G' },
      ],
      cpuUsage: '15.8%',
      memUsed: '11694MB',
      memTotal: '16384MB',
      startedAt: '2023-11-14 23:13:20',
    })
  })
})

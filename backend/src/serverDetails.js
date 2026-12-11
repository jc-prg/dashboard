'use strict'

const fs = require('fs')
const { runSshCommand } = require('./ssh')
const { loadConfig } = require('./config')
const { getStatus } = require('./healthcheck')

const DEFAULT_CHECK_INTERVAL_S = 60
const SCHEDULER_TICK_MS = 5000

// Last successfully fetched details per server:
// { [itemId]: { storageList, cpuUsage, memUsed, memTotal, startedAt, fetchedAt, os, … } }
// Persisted so they survive restarts: the details view and the warnings on the tiles keep
// showing the last known values while a server is offline.
const DETAILS_FILE = () => process.env.SERVER_DETAILS_FILE || '/app/config/state/server-details.json'
const detailsCache = loadLastKnown()

function loadLastKnown() {
  try {
    const parsed = JSON.parse(fs.readFileSync(DETAILS_FILE(), 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function saveLastKnown() {
  try {
    fs.writeFileSync(DETAILS_FILE(), JSON.stringify(detailsCache), 'utf8')
  } catch (err) {
    console.error('[serverDetails] Failed to write details cache:', err.message)
  }
}

// Drop stored details of items that no longer exist
function pruneServerDetails(itemIds) {
  const keep = new Set(itemIds)
  const stale = Object.keys(detailsCache).filter(id => !keep.has(id))
  if (stale.length === 0) return
  stale.forEach(id => { delete detailsCache[id] })
  saveLastKnown()
}

function buildLinuxCommand() {
  return [
    "awk -F= '/^PRETTY_NAME/{gsub(/\"/,\"\",$2); print \"DISTRO:\"$2}' /etc/os-release",
    'echo "KERNEL:$(uname -r)"',
    // All real mounts: exclude virtual/pseudo filesystems, output STORAGE:<mount>=<pct%>|<used>|<total>
    "df -h | awk 'NR>1 && $1 !~ /^(tmpfs|devtmpfs|udev|none|overlay|shm|cgroupfs|squashfs)/ && $6 ~ /^\\//{printf \"STORAGE:%s=%s|%s|%s\\n\",$6,$5,$3,$2}'",
    // Current CPU usage: two samples of /proc/stat one second apart (user..steal, idle = idle+iowait)
    "{ head -1 /proc/stat; sleep 1; head -1 /proc/stat; } | awk '{t=0;for(i=2;i<=9;i++)t+=$i; if(NR==1){t1=t;i1=$5+$6}else{t2=t;i2=$5+$6}} END{d=t2-t1;printf \"CPU:%.1f\\n\",(d>0)?(d-(i2-i1))/d*100:0}'",
    "awk '/MemTotal/{t=$2} /MemAvailable/{a=$2} END{printf \"MEM_USED:%dMB\\nMEM_TOTAL:%dMB\\n\",int((t-a)/1024),int(t/1024)}' /proc/meminfo",
    "b=$(awk '/^btime/{print $2}' /proc/stat); echo \"STARTED:$(date -d @$b '+%Y-%m-%d %H:%M:%S' 2>/dev/null || awk -v b=$b 'BEGIN{print strftime(\"%Y-%m-%d %H:%M:%S\",b)}')\"",
  ].join('; ')
}

// macOS has no /proc: use sw_vers, BSD df, top, vm_stat/sysctl and kern.boottime instead.
// The commands also run under zsh (the default login shell on macOS).
function buildMacosCommand() {
  return [
    'echo "DISTRO:$(sw_vers -productName) $(sw_vers -productVersion)"',
    'echo "KERNEL:$(uname -r)"',
    // Usage per disk, not per mount point: real disks only (/dev/…), POSIX format in KiB; mount
    // points may contain spaces ($6..NF). Volumes are grouped by their disk (/dev/disk3s1s1 → disk3).
    // APFS volumes of one container all report the container's size and free space, so volumes
    // with the same free space count once; other partitions of the disk are added up.
    // Used = size - free (all volumes, snapshots etc.). A disk is named after / if it holds it,
    // otherwise after its first mount point outside /System/Volumes (/Volumes/<name> for external
    // ones); disks with only system volumes there (e.g. the iBoot container on Apple Silicon) are skipped.
    // Sizes are formatted like `df -h` on Linux (e.g. 20G, 1.5T).
    "df -kP | awk 'function h(k){u=\"KMGTP\";i=1;while(k>=1024&&i<5){k/=1024;i++};return sprintf((k<10&&i>1)?\"%.1f%s\":\"%.0f%s\",k,substr(u,i,1))} " +
      "NR>1 && $1 ~ /^\\/dev\\/disk/ {m=$6;for(i=7;i<=NF;i++)m=m\" \"$i; d=$1;sub(/s[0-9].*$/,\"\",d); " +
      "if(!(d in tot))o[++n]=d; if(m !~ /^\\/System\\/Volumes\\// && (!(d in name) || m == \"/\"))name[d]=m; " +
      "if(!((d SUBSEP $4) in seen)){seen[d,$4]=1;tot[d]+=$2;used[d]+=$2-$4}} " +
      "END{for(j=1;j<=n;j++){d=o[j];if(!(d in name))continue;t=tot[d];p=(t>0)?int((used[d]*100+t-1)/t):0;printf \"STORAGE:%s=%d%%|%s|%s\\n\",name[d],p,h(used[d]),h(t)}}'",
    // Two top samples one second apart; the second reflects current usage ("CPU usage: x% user, y% sys, z% idle")
    "top -l 2 -n 0 -s 1 | awk '/^CPU usage/{v=$7} END{gsub(/%/,\"\",v); printf \"CPU:%.1f\\n\",(v==\"\")?0:100-v}'",
    // Used = total - (free + inactive + speculative pages), comparable to MemAvailable on Linux
    "vm_stat | awk -v t=\"$(sysctl -n hw.memsize)\" -v ps=\"$(sysctl -n hw.pagesize)\" '/^Pages (free|inactive|speculative):/{a+=$NF+0} END{printf \"MEM_USED:%dMB\\nMEM_TOTAL:%dMB\\n\",int((t-a*ps)/1048576),int(t/1048576)}'",
    // kern.boottime: "{ sec = 1700000000, usec = 0 } Thu Nov …"
    "b=$(sysctl -n kern.boottime | awk -F'[ ,]+' '{print $4}'); echo \"STARTED:$(date -r \"$b\" '+%Y-%m-%d %H:%M:%S')\"",
  ].join('; ')
}

function buildServerCommand(os) {
  if (os === 'windows') return buildWindowsCommand()
  if (os === 'macos') return buildMacosCommand()
  return buildLinuxCommand()
}

function buildWindowsCommand() {
  const ps = [
    // All drives with available space, output STORAGE:<root>=<pct%>|<used>GB|<total>GB
    'Get-PSDrive -PSProvider FileSystem | Where-Object {$_.Free -ne $null} | ForEach-Object { $f=[math]::Round($_.Free/1GB,1); $u=[math]::Round($_.Used/1GB,1); $tot=$f+$u; $pct=if($tot -gt 0){[math]::Round($u/$tot*100)}else{0}; Write-Host ("STORAGE:"+$_.Root+"="+$pct+"%|"+$u+"GB|"+$tot+"GB") }',
    '$cpu=(Get-WmiObject Win32_Processor|Measure-Object LoadPercentage -Average).Average',
    'Write-Host ("CPU:"+$cpu)',
    '$os=Get-WmiObject Win32_OperatingSystem',
    'Write-Host ("DISTRO:"+$os.Caption)',
    '$mt=[math]::Round($os.TotalVisibleMemorySize/1024)',
    '$mf=[math]::Round($os.FreePhysicalMemory/1024)',
    'Write-Host ("MEM_USED:"+($mt-$mf)+"MB")',
    'Write-Host ("MEM_TOTAL:"+$mt+"MB")',
    'Write-Host ("STARTED:"+$os.ConvertToDateTime($os.LastBootUpTime))',
  ].join('; ')
  return `powershell -NoProfile -Command "${ps}"`
}

function parseOutput(stdout) {
  const kv = {}
  const storageList = []
  for (const line of stdout.split('\n')) {
    // STORAGE:<mount>=<pct%>|<used>|<total>  (handled before generic split to support paths with colons)
    if (line.startsWith('STORAGE:')) {
      const rest = line.slice(8)
      const eqIdx = rest.indexOf('=')
      if (eqIdx !== -1) {
        storageList.push({ mount: rest.slice(0, eqIdx).trim(), value: rest.slice(eqIdx + 1).trim() })
      }
      continue
    }
    const idx = line.indexOf(':')
    if (idx === -1) continue
    kv[line.slice(0, idx).trim()] = line.slice(idx + 1).trim()
  }
  return {
    distro: kv.DISTRO || null,
    kernel: kv.KERNEL || null,
    storageList,
    cpuUsage: kv.CPU != null ? `${parseFloat(kv.CPU).toFixed(1)}%` : null,
    memUsed: kv.MEM_USED || null,
    memTotal: kv.MEM_TOTAL || null,
    startedAt: kv.STARTED || null,
  }
}

function checkIntervalMs(item) {
  return (item.management?.check_interval || DEFAULT_CHECK_INTERVAL_S) * 1000
}

// ─── Storage monitoring (usage within a path) ────────────────────────────────

// du can be slow on big directories, so paths are measured at most every 5 minutes
const PATH_USAGE_TTL_MS = 5 * 60 * 1000
const BYTES_PER_GB = 1024 ** 3

// Cache: { [itemId]: { key, list: [{ path, usedBytes }], fetchedAt } }
const pathUsageCache = {}

function monitoredPaths(item) {
  const list = item.management?.storage_monitoring
  return Array.isArray(list) ? list.map(e => e.path).filter(Boolean) : []
}

// PowerShell has no cycle-safe recursive size, so walk the tree ourselves (Windows):
// - N:  normalize a path (no trailing separator, except for a drive root like C:\)
// - RL: resolve a symlink / junction (also chains, max. 20 hops) to its real item, or $null
// - W:  total file size below a directory (stack walk, no recursion depth limit)
// - DS: size of a path, of each subdirectory directly inside it, and of the files directly inside it. Links are followed; every real
//       directory is visited only once (this also breaks cycles), and linked files are only
//       counted if their directory is not part of the walk anyway. $dirs/$files are DS's
//       variables, which W sees through PowerShell's dynamic scoping.
// Only single quotes are used, because the script is passed inside double quotes.
const PS_DIR_SIZE = [
  "function N($s){if($s.Length -gt 3){$s.TrimEnd('\\','/')}else{$s}}",
  "function RL($i,$b){$n=0;while($i -and $i.LinkType -and $n -lt 20){$t=@($i.Target)[0];if(-not $t){return $null};if($t.StartsWith('\\??\\')){$t=$t.Substring(4)};if(-not [IO.Path]::IsPathRooted($t)){$t=Join-Path $b $t};$t=[IO.Path]::GetFullPath($t);$b=Split-Path $t;$i=Get-Item -LiteralPath $t -Force -ErrorAction SilentlyContinue;$n++};if($i -and -not $i.LinkType){$i}else{$null}}",
  "function W($start,$k){$s=[int64]0;$stack=New-Object System.Collections.Stack;$stack.Push($start)" +
    ";while($stack.Count){$d=$stack.Pop();foreach($c in @(Get-ChildItem -LiteralPath $d -Force -ErrorAction SilentlyContinue)){if($c.LinkType){$c=RL $c $d;if(-not $c){continue};if(-not $c.PSIsContainer){$files[(N $c.FullName)]=@($c,$k);continue}};if($c.PSIsContainer){$f=N $c.FullName;if($dirs.Add($f)){$stack.Push($f)}}else{$s+=$c.Length}}};$s}",
  "function DS($p){$i=Get-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue;if($i -and $i.LinkType){$i=RL $i (Split-Path $i.FullName)};if(-not $i){return};if(-not $i.PSIsContainer){Write-Host ('PATH:'+$p+'='+$i.Length);return}" +
    ";$dirs=New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase);$files=@{};$kids=@{};$loose=[int64]0;$r=N $i.FullName;[void]$dirs.Add($r)" +
    ";foreach($c in @(Get-ChildItem -LiteralPath $r -Force -ErrorAction SilentlyContinue)){$k=$c.Name;if($c.LinkType){$c=RL $c $r;if(-not $c){continue};if(-not $c.PSIsContainer){$files[(N $c.FullName)]=@($c,$null);continue}};if($c.PSIsContainer){$f=N $c.FullName;if($dirs.Add($f)){$kids[$k]=W $f $k}}else{$loose+=$c.Length}}" +
    ";foreach($e in $files.Values){if(-not $dirs.Contains((N $e[0].DirectoryName))){if($e[1] -eq $null){$loose+=$e[0].Length}else{$kids[$e[1]]=[int64]$kids[$e[1]]+$e[0].Length}}}" +
    ";$sum=$loose;foreach($v in $kids.Values){$sum+=$v};Write-Host ('PATH:'+$p+'='+$sum);Write-Host ('FILES:'+$p+'='+$loose);foreach($k in $kids.Keys){Write-Host ('SUB:'+$p+'|'+$k+'='+$kids[$k])}}",
].join('; ')

// Paths are validated to letters, digits, / \ . _ - and spaces (no |), so single quotes are safe.
// Symlinks are followed (also when the path itself is one) without looping on cycles.
// Windows output per existing path: PATH:<path>=<bytes>, FILES:<path>=<bytes of the files directly
// inside> and SUB:<path>|<subdirectory>=<bytes>
function buildPathUsageScript(paths) {
  return PS_DIR_SIZE + '; ' + paths.map(p => `DS '${p}'`).join('; ')
}

function buildPathUsageCommand(paths, os) {
  if (os === 'windows') return `powershell -NoProfile -Command "${buildPathUsageScript(paths)}"`
  // du -L follows symlinks; GNU, BusyBox and BSD (macOS) du skip directory cycles and count every file
  // only once, even when it is reachable through several links. -d 1 also lists every
  // subdirectory directly inside the path ("<KiB>\t<path>/<dir>"), the path's total comes last;
  // the files directly inside are the rest. Unreadable subdirs are skipped, missing paths print nothing.
  return paths.map(p => `echo 'DU:${p}'; du -kL -d 1 -- '${p}' 2>/dev/null; echo 'DUEND'`).join('; ') + '; true'
}

const MAX_PATH_CHILDREN = 30

// Largest subdirectories first; the rest is summed up in `others`.
// filesBytes: files directly inside the path (defaults to what the subdirectories don't cover)
function withChildren(entry, children, filesBytes) {
  children.sort((a, b) => b.usedBytes - a.usedBytes)
  const rest = children.slice(MAX_PATH_CHILDREN)
  return {
    ...entry,
    children: children.slice(0, MAX_PATH_CHILDREN),
    others: rest.length ? { count: rest.length, usedBytes: rest.reduce((sum, c) => sum + c.usedBytes, 0) } : null,
    filesBytes: filesBytes ?? Math.max(0, entry.usedBytes - children.reduce((sum, c) => sum + c.usedBytes, 0)),
  }
}

function parsePathUsage(stdout) {
  const list = []
  const windows = new Map() // path → { entry, children, filesBytes } for PATH:/FILES:/SUB: lines
  let block = null          // du output between DU:<path> and DUEND
  for (const line of stdout.split('\n')) {
    if (line.startsWith('DU:')) { block = { path: line.slice(3).trim(), rows: [] }; continue }
    if (line.trim() === 'DUEND') {
      if (block?.rows.length) {
        const total = block.rows[block.rows.length - 1]
        const prefix = total.full.replace(/\/+$/, '') + '/'
        const children = block.rows.slice(0, -1)
          .filter(r => r.full.startsWith(prefix))
          .map(r => ({ name: r.full.slice(prefix.length), usedBytes: r.kib * 1024 }))
        list.push(withChildren({ path: block.path, usedBytes: total.kib * 1024 }, children))
      }
      block = null
      continue
    }
    if (block) {
      const m = /^(\d+)\t(.+)$/.exec(line)
      if (m) block.rows.push({ kib: Number(m[1]), full: m[2] })
      continue
    }
    const kind = /^(PATH|FILES|SUB):/.exec(line)?.[1]
    if (!kind) continue
    const rest = line.slice(kind.length + 1).replace(/\r$/, '')
    const eqIdx = rest.lastIndexOf('=')
    const bytes = Number(rest.slice(eqIdx + 1))
    if (eqIdx <= 0 || !Number.isFinite(bytes)) continue
    const key = rest.slice(0, eqIdx)
    const sep = kind === 'SUB' ? key.indexOf('|') : -1
    if (kind === 'SUB' && sep <= 0) continue
    const path = kind === 'SUB' ? key.slice(0, sep) : key
    if (!windows.has(path)) windows.set(path, { entry: null, children: [], filesBytes: undefined })
    const w = windows.get(path)
    if (kind === 'PATH') w.entry = { path, usedBytes: bytes }
    else if (kind === 'FILES') w.filesBytes = bytes
    else w.children.push({ name: key.slice(sep + 1), usedBytes: bytes })
  }
  for (const { entry, children, filesBytes } of windows.values()) {
    if (entry) list.push(withChildren(entry, children, filesBytes))
  }
  return list
}

// Usage of the monitored paths → { list, fetchedAt }; failures keep the last known values
async function fetchPathUsage(item, os) {
  const paths = monitoredPaths(item)
  if (paths.length === 0) return { list: [], fetchedAt: null }
  const key = JSON.stringify([os, paths])
  const cached = pathUsageCache[item.id]?.key === key ? pathUsageCache[item.id] : null
  if (cached && Date.now() - cached.fetchedAt < Math.max(checkIntervalMs(item), PATH_USAGE_TTL_MS)) {
    return cached
  }
  const mgmt = item.management
  try {
    const sshResult = await runSshCommand({
      host: mgmt.host,
      port: mgmt.port || 22,
      user: mgmt.user,
      keyPath: mgmt.ssh_key,
      command: buildPathUsageCommand(paths, os),
      timeoutMs: 15000,
      commandTimeoutMs: 120000,
    })
    const list = parsePathUsage(sshResult.stdout)
    pathUsageCache[item.id] = { key, list, fetchedAt: Date.now() }
    return pathUsageCache[item.id]
  } catch (err) {
    console.warn(`[serverDetails] Failed to measure monitored paths of "${item.id}": ${err.message}`)
    return cached || { list: [], fetchedAt: null }
  }
}

async function fetchServerDetails(item, { force = false } = {}) {
  const cached = detailsCache[item.id]
  if (!force && cached && Date.now() - new Date(cached.fetchedAt).getTime() < checkIntervalMs(item)) {
    return cached
  }

  const mgmt = item.management
  const os = mgmt.os || 'linux'
  const command = buildServerCommand(os)

  const sshResult = await runSshCommand({
    host: mgmt.host,
    port: mgmt.port || 22,
    user: mgmt.user,
    keyPath: mgmt.ssh_key,
    command,
    timeoutMs: 15000,
  })

  const pathUsage = await fetchPathUsage(item, os)
  const data = {
    ...parseOutput(sshResult.stdout),
    pathUsage: pathUsage.list,
    pathUsageFetchedAt: pathUsage.fetchedAt ? new Date(pathUsage.fetchedAt).toISOString() : null,
    fetchedAt: new Date().toISOString(),
    os,
  }

  detailsCache[item.id] = data
  saveLastKnown()
  return data
}

// Details for the details view. While the server is offline (health check) no SSH connection is
// attempted and the last known values are returned with `offline: true`; when the SSH fetch fails,
// they are returned with `stale: true` and the error. Throws only when nothing is known yet.
async function getServerDetails(item) {
  const known = () => detailsCache[item.id]
  if (getStatus(item.id)?.status === 'offline') {
    if (!known()) throw new Error('Server is offline and no details are known yet')
    return { ...known(), offline: true, warnings: computeWarnings(item, known()) }
  }
  try {
    const data = await fetchServerDetails(item)
    return { ...data, warnings: getWarnings(item) }
  } catch (err) {
    if (!known()) throw err
    return { ...known(), stale: true, error: err.message, warnings: computeWarnings(item, known()) }
  }
}

// ─── Compose dir storage ─────────────────────────────────────────────────────

const COMPOSE_STORAGE_TTL_MS = 5 * 60 * 1000

// Cache: { [itemId]: { usedStorage, composeDir, fetchedAt } }
const composeStorageCache = {}

// Disk usage of an ssh-compose item's compose_dir, measured with `du` over the referenced
// server's SSH credentials. du can be slow on big directories, so results are cached.
async function fetchComposeStorage(item, allItems, { force = false } = {}) {
  const mgmt = item.management
  const cached = composeStorageCache[item.id]
  if (!force && cached && cached.composeDir === mgmt.compose_dir &&
      Date.now() - new Date(cached.fetchedAt).getTime() < COMPOSE_STORAGE_TTL_MS) {
    return cached
  }

  const server = allItems.find(i => i.id === mgmt.server_id)
  if (server?.management?.type !== 'ssh-server') {
    throw new Error(`Referenced server "${mgmt.server_id}" not found or has no management configured`)
  }

  // compose_dir is validated to [A-Za-z0-9/._-]; unreadable subdirs (e.g. root-owned volumes)
  // make du exit non-zero but it still prints the total for what it could read
  const sshResult = await runSshCommand({
    host: server.management.host,
    port: server.management.port || 22,
    user: server.management.user,
    keyPath: server.management.ssh_key,
    command: `du -sh -- '${mgmt.compose_dir}' 2>/dev/null | tail -n 1 | cut -f1`,
    timeoutMs: 15000,
    commandTimeoutMs: 60000,
  })

  const usedStorage = sshResult.stdout.trim()
  if (!usedStorage) throw new Error('Could not determine storage usage')

  const data = { usedStorage, composeDir: mgmt.compose_dir, fetchedAt: new Date().toISOString() }
  composeStorageCache[item.id] = data
  return data
}

// ─── Warnings ────────────────────────────────────────────────────────────────

function memoryPercent(details) {
  const used = parseInt(details.memUsed, 10)
  const total = parseInt(details.memTotal, 10)
  return used >= 0 && total > 0 ? Math.round(used / total * 100) : NaN
}

// Compare current usage against the thresholds in management (cpu_warning, memory_warning,
// storage_warnings per mount, storage_monitoring per path in GB). Unset thresholds and mounts the server doesn't report never warn.
function computeWarnings(item, details) {
  const mgmt = item.management
  if (!details || !mgmt) return []
  const warnings = []

  const cpu = parseFloat(details.cpuUsage)
  if (typeof mgmt.cpu_warning === 'number' && cpu >= mgmt.cpu_warning) {
    const usedPercent = Math.round(cpu)
    warnings.push({
      type: 'cpu',
      usedPercent,
      threshold: mgmt.cpu_warning,
      message: `High CPU usage: ${usedPercent}% (warning at ${mgmt.cpu_warning}%)`,
    })
  }

  const mem = memoryPercent(details)
  if (typeof mgmt.memory_warning === 'number' && mem >= mgmt.memory_warning) {
    warnings.push({
      type: 'memory',
      usedPercent: mem,
      threshold: mgmt.memory_warning,
      message: `High memory usage: ${mem}% (warning at ${mgmt.memory_warning}%)`,
    })
  }

  const thresholds = Array.isArray(mgmt.storage_warnings) ? mgmt.storage_warnings : []
  for (const { mount, percent } of thresholds) {
    if (typeof percent !== 'number') continue
    const entry = details.storageList?.find(s => s.mount === mount)
    if (!entry) continue
    const usedPercent = parseInt(entry.value, 10)
    if (Number.isNaN(usedPercent) || usedPercent < percent) continue
    warnings.push({
      type: 'storage',
      mount,
      usedPercent,
      threshold: percent,
      message: `Low storage on ${mount}: ${usedPercent}% used (warning at ${percent}%)`,
    })
  }

  const monitoring = Array.isArray(mgmt.storage_monitoring) ? mgmt.storage_monitoring : []
  for (const { path, max_gb: maxGb } of monitoring) {
    if (typeof maxGb !== 'number') continue
    const entry = details.pathUsage?.find(p => p.path === path)
    if (!entry) continue
    const usedGb = entry.usedBytes / BYTES_PER_GB
    if (usedGb < maxGb) continue
    const shown = Math.round(usedGb * 10) / 10
    warnings.push({
      type: 'path',
      path,
      usedGb: shown,
      threshold: maxGb,
      message: `High storage usage in ${path}: ${shown} GB used (warning at ${maxGb} GB)`,
    })
  }
  return warnings
}

// Warnings from the last known details (no SSH call). Thresholds are read from the
// current item, so edits take effect immediately.
function getWarnings(item) {
  if (item.management?.type !== 'ssh-server') return []
  return computeWarnings(item, detailsCache[item.id])
}

function needsWarningPoll(item) {
  const mgmt = item.management
  if (mgmt?.type !== 'ssh-server') return false
  return typeof mgmt.cpu_warning === 'number' || typeof mgmt.memory_warning === 'number' ||
    mgmt.storage_warnings?.length > 0 ||
    // Paths without a limit are only measured when the details are opened
    (Array.isArray(mgmt.storage_monitoring) && mgmt.storage_monitoring.some(e => typeof e.max_gb === 'number'))
}

// Item ids with an SSH fetch in progress, so slow servers aren't queried twice at once
const inFlight = new Set()

// Refresh details for one item in the background; failures keep the last known data.
async function refreshDetails(item) {
  if (inFlight.has(item.id)) return
  inFlight.add(item.id)
  try {
    await fetchServerDetails(item, { force: true })
  } catch (err) {
    console.warn(`[serverDetails] Failed to fetch details for "${item.id}": ${err.message}`)
  } finally {
    inFlight.delete(item.id)
  }
}

function isDue(item, now = Date.now()) {
  const cached = detailsCache[item.id]
  if (!cached) return true
  return now - new Date(cached.fetchedAt).getTime() >= checkIntervalMs(item)
}

async function pollWarningServers() {
  let items
  try {
    items = loadConfig()
  } catch (err) {
    console.error('[serverDetails] Failed to load config, skipping cycle:', err.message)
    return
  }
  await Promise.all(
    items
      .filter(needsWarningPoll)
      .filter(item => getStatus(item.id).status !== 'offline')
      .filter(item => isDue(item))
      .map(refreshDetails)
  )
}

// Ticks frequently; each server is re-checked once its own check_interval has elapsed.
function startWarningScheduler() {
  pollWarningServers()
  setInterval(pollWarningServers, SCHEDULER_TICK_MS)
}

module.exports = {
  fetchServerDetails,
  getServerDetails,
  pruneServerDetails,
  fetchComposeStorage,
  computeWarnings,
  getWarnings,
  buildServerCommand,
  parseOutput,
  buildPathUsageCommand,
  buildPathUsageScript,
  parsePathUsage,
  needsWarningPoll,
  refreshDetails,
  isDue,
  DEFAULT_CHECK_INTERVAL_S,
  startWarningScheduler,
}

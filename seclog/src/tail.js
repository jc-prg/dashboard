'use strict'

const fs = require('fs')

const MAX_CHUNK = 4 * 1024 * 1024

// Follows a growing log file by polling (works on bind mounts, no inotify needed).
// - start: reads only the last `initialBytes`, so a large file does not flood the buffer
// - rotation (rename + new file): detected by a changed inode, the new file is read from 0
// - truncate (copytruncate): detected by size < offset, read again from 0
// - incomplete last line: kept until the newline arrives
// No persistent offset yet (P1 keeps everything in memory) - added with SQLite in P2.
class Tail {
  constructor(path, { onLine, onError = () => {}, intervalMs = 1000, initialBytes = 64 * 1024, maxLine = 16 * 1024 } = {}) {
    this.path = path
    this.onLine = onLine
    this.onError = onError
    this.intervalMs = intervalMs
    this.initialBytes = initialBytes
    this.maxLine = maxLine
    this.ino = null
    this.offset = 0
    this.partial = ''
    this.started = false
    this.timer = null
    this.status = { present: false, size: 0, rotations: 0, error: null }
  }

  start() {
    this.poll()
    this.timer = setInterval(() => this.poll(), this.intervalMs)
    this.timer.unref?.()
    return this
  }

  stop() {
    clearInterval(this.timer)
    this.timer = null
  }

  poll() {
    let st
    try {
      st = fs.statSync(this.path)
    } catch (err) {
      this.status = { ...this.status, present: false, size: 0, error: err.code === 'ENOENT' ? null : err.message }
      // the file may come back (rotation without create): read it from the start then
      if (this.ino !== null) { this.ino = null; this.offset = 0; this.partial = ''; this.status.rotations++ }
      this.started = true
      return
    }

    if (this.ino === null || st.ino !== this.ino) {
      const first = !this.started
      if (this.ino !== null) this.status.rotations++
      this.ino = st.ino
      this.partial = ''
      // first start: only the tail of the file; after a rotation: the whole new file
      this.offset = first ? Math.max(0, st.size - this.initialBytes) : 0
      // started in the middle of a line: drop that fragment
      this.skipFirstLine = first && this.offset > 0 && this.byteAt(this.offset - 1) !== 0x0a
    } else if (st.size < this.offset) {
      this.status.rotations++
      this.offset = 0
      this.partial = ''
    }
    this.started = true
    this.status = { ...this.status, present: true, size: st.size, error: null }
    if (st.size > this.offset) this.read(st.size)
  }

  byteAt(pos) {
    let fd
    try {
      fd = fs.openSync(this.path, 'r')
      const buf = Buffer.alloc(1)
      return fs.readSync(fd, buf, 0, 1, pos) === 1 ? buf[0] : null
    } catch {
      return null
    } finally {
      if (fd !== undefined) fs.closeSync(fd)
    }
  }

  read(size) {
    let fd
    try {
      fd = fs.openSync(this.path, 'r')
      // at most MAX_CHUNK per poll, the rest follows on the next polls
      const len = Math.min(size - this.offset, MAX_CHUNK)
      const buf = Buffer.alloc(len)
      const n = fs.readSync(fd, buf, 0, len, this.offset)
      this.offset += n
      this.emit(buf.toString('utf8', 0, n))
    } catch (err) {
      this.status.error = err.message
      this.onError(err)
    } finally {
      if (fd !== undefined) fs.closeSync(fd)
    }
  }

  emit(chunk) {
    const lines = (this.partial + chunk).split('\n')
    this.partial = lines.pop()
    if (this.partial.length > this.maxLine) this.partial = '' // garbage without newline
    if (this.skipFirstLine) { lines.shift(); this.skipFirstLine = false } // started mid-line
    for (const line of lines) {
      if (line.trim()) this.onLine(line.length > this.maxLine ? line.slice(0, this.maxLine) : line)
    }
  }
}

module.exports = { Tail }

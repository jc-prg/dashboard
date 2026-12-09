'use strict'

const fs = require('fs')

const MAX_CHUNK = 4 * 1024 * 1024
const NL = 0x0a
// one shared read buffer (single-threaded, lines are copied into strings before returning)
let shared = null

// Follows one log file by polling (robust on bind mounts). Returns complete lines only;
// the cursor always points behind the last complete line, so it can be stored together
// with the processed events (same DB transaction) - a restart neither repeats nor skips lines.
//
// - rotation (rename + new file): the open fd still points to the old file -> read its rest,
//   then the new file from 0
// - rotated while seclog was down: if `<path>.1` has the stored inode, read its rest first
// - truncate (copytruncate): size < offset -> from 0
// - no cursor yet: from the start of the file (startAt: 'end' skips the existing content)
class FileTail {
  constructor(path, { cursor = null, startAt = 'start', maxLine = 16 * 1024 } = {}) {
    this.path = path
    this.cursor = cursor            // { inode, offset } from the db
    this.startAt = startAt
    this.maxLine = maxLine
    this.fd = null
    this.ino = null
    this.offset = 0
    this.status = { present: false, size: 0, error: null, rotations: 0 }
  }

  close() {
    if (this.fd !== null) { try { fs.closeSync(this.fd) } catch { /* ignore */ } }
    this.fd = null
  }

  // -> { lines: string[], cursor: {inode, offset} | null }
  poll() {
    const lines = []
    let st = null
    try {
      st = fs.statSync(this.path)
    } catch (err) {
      if (err.code !== 'ENOENT') this.status.error = err.message
    }

    if (this.fd !== null) {
      const rotated = !st || st.ino !== this.ino
      if (rotated) {
        this.readAll(lines)          // rest of the old file via the still open fd
        this.close()
        this.status.rotations++
        this.offset = 0
      } else if (st.size < this.offset) {
        this.status.rotations++     // copytruncate
        this.offset = 0
      }
    }

    if (!st) {
      this.status = { ...this.status, present: false, size: 0 }
      return { lines, cursor: this.currentCursor() }
    }

    if (this.fd === null) {
      try {
        this.fd = fs.openSync(this.path, 'r')
      } catch (err) {
        this.status = { ...this.status, present: true, error: err.message }
        return { lines, cursor: this.currentCursor() }
      }
      this.ino = fs.fstatSync(this.fd).ino
      this.offset = this.initialOffset(st, lines)
    }

    this.status = { ...this.status, present: true, size: st.size, error: null }
    this.readAll(lines)
    return { lines, cursor: this.currentCursor() }
  }

  initialOffset(st, lines) {
    const c = this.cursor
    this.cursor = null                       // only used once
    if (c && Number(c.inode) === this.ino) return c.offset <= st.size ? c.offset : 0
    if (c) {
      // rotated while we were down: finish the old file if logrotate kept it as .1
      try {
        const old = `${this.path}.1`
        if (fs.statSync(old).ino === Number(c.inode)) this.readFile(old, c.offset, lines)
      } catch { /* not there */ }
      return 0
    }
    return this.startAt === 'end' ? st.size : 0
  }

  currentCursor() {
    return this.ino === null ? null : { inode: this.ino, offset: this.offset }
  }

  readAll(lines) {
    if (this.fd === null) return
    for (;;) {
      const n = this.readChunk(this.fd, this.offset, lines)
      if (n <= 0) return
      this.offset += n
    }
  }

  readFile(path, offset, lines) {
    const fd = fs.openSync(path, 'r')
    try {
      let pos = offset
      for (;;) {
        const n = this.readChunk(fd, pos, lines)
        if (n <= 0) return
        pos += n
      }
    } finally {
      fs.closeSync(fd)
    }
  }

  // reads from pos, appends complete lines, returns the consumed bytes (up to the last newline)
  readChunk(fd, pos, lines) {
    const buf = shared || (shared = Buffer.allocUnsafe(MAX_CHUNK))
    let n
    try {
      n = fs.readSync(fd, buf, 0, MAX_CHUNK, pos)
    } catch (err) {
      this.status.error = err.message
      return 0
    }
    if (n === 0) return 0
    const last = buf.lastIndexOf(NL, n - 1)
    if (last === -1) return n === MAX_CHUNK ? n : 0   // giant line without newline: skip it
    let start = 0
    while (start <= last) {
      const end = buf.indexOf(NL, start)
      const line = buf.toString('utf8', start, Math.min(end, start + this.maxLine))
      if (line.trim()) lines.push(line)
      start = end + 1
    }
    return last + 1
  }
}

module.exports = { FileTail }

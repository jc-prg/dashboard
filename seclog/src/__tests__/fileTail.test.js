'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')
const { FileTail } = require('../inputs/fileTail')

let dir, file
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seclog-tail-'))
  file = path.join(dir, 'access.json')
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('FileTail', () => {
  it('reads existing and appended lines', () => {
    fs.writeFileSync(file, 'a\nb\n')
    const t = new FileTail(file)
    expect(t.poll().lines).toEqual(['a', 'b'])
    fs.appendFileSync(file, 'c\n')
    expect(t.poll().lines).toEqual(['c'])
    t.close()
  })

  it('returns only complete lines and keeps the cursor before an incomplete one', () => {
    fs.writeFileSync(file, 'a\npart')
    const t = new FileTail(file)
    const r = t.poll()
    expect(r.lines).toEqual(['a'])
    expect(r.cursor.offset).toBe(2)
    fs.appendFileSync(file, 'ial\n')
    expect(t.poll().lines).toEqual(['partial'])
    t.close()
  })

  it('continues after a restart at the stored cursor - no duplicates, no gaps', () => {
    fs.writeFileSync(file, 'a\nb\n')
    const t1 = new FileTail(file)
    const { cursor } = t1.poll()
    t1.close()
    fs.appendFileSync(file, 'c\n')
    const t2 = new FileTail(file, { cursor })
    expect(t2.poll().lines).toEqual(['c'])
    t2.close()
  })

  it('reads the rest of the old file after a rotation (rename), then the new file', () => {
    fs.writeFileSync(file, 'old1\n')
    const t = new FileTail(file)
    t.poll()
    fs.appendFileSync(file, 'old2\n')           // written just before the rotation
    fs.renameSync(file, file + '.1')
    fs.writeFileSync(file, 'new1\n')
    expect(t.poll().lines).toEqual(['old2', 'new1'])
    expect(t.status.rotations).toBe(1)
    t.close()
  })

  it('finishes <path>.1 when the file was rotated while seclog was down', () => {
    fs.writeFileSync(file, 'a\n')
    const t1 = new FileTail(file)
    const { cursor } = t1.poll()
    t1.close()
    fs.appendFileSync(file, 'b\n')
    fs.renameSync(file, file + '.1')
    fs.writeFileSync(file, 'c\n')
    const t2 = new FileTail(file, { cursor })
    expect(t2.poll().lines).toEqual(['b', 'c'])
    t2.close()
  })

  it('reads again from 0 after copytruncate', () => {
    fs.writeFileSync(file, 'one\ntwo\n')
    const t = new FileTail(file)
    t.poll()
    fs.truncateSync(file, 0)
    fs.appendFileSync(file, 'three\n')
    expect(t.poll().lines).toEqual(['three'])
    t.close()
  })

  it('waits for a missing file', () => {
    const t = new FileTail(file)
    expect(t.poll()).toEqual({ lines: [], cursor: null })
    expect(t.status.present).toBe(false)
    fs.writeFileSync(file, 'x\n')
    expect(t.poll().lines).toEqual(['x'])
    t.close()
  })

  it('skips existing content with startAt: end', () => {
    fs.writeFileSync(file, 'old\n')
    const t = new FileTail(file, { startAt: 'end' })
    expect(t.poll().lines).toEqual([])
    fs.appendFileSync(file, 'new\n')
    expect(t.poll().lines).toEqual(['new'])
    t.close()
  })
})

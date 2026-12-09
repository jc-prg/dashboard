'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')
const { Tail } = require('../tail')

let dir, file, lines, tail

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seclog-tail-'))
  file = path.join(dir, 'access.json')
  lines = []
})

afterEach(() => {
  tail?.stop()
  fs.rmSync(dir, { recursive: true, force: true })
})

function make(opts = {}) {
  tail = new Tail(file, { onLine: l => lines.push(l), ...opts })
  return tail
}

describe('Tail', () => {
  it('reads existing lines on start and appended lines on the next poll', () => {
    fs.writeFileSync(file, 'a\nb\n')
    make().poll()
    expect(lines).toEqual(['a', 'b'])
    fs.appendFileSync(file, 'c\n')
    tail.poll()
    expect(lines).toEqual(['a', 'b', 'c'])
  })

  it('keeps an incomplete line until its newline arrives', () => {
    fs.writeFileSync(file, 'a\npart')
    make().poll()
    expect(lines).toEqual(['a'])
    fs.appendFileSync(file, 'ial\n')
    tail.poll()
    expect(lines).toEqual(['a', 'partial'])
  })

  it('reads only the tail of a large file on start and drops the cut first line', () => {
    fs.writeFileSync(file, 'x'.repeat(100) + '\nlast1\nlast2\n')
    make({ initialBytes: 20 }).poll()
    expect(lines).toEqual(['last1', 'last2'])
  })

  it('keeps the first line when the start offset is exactly at a line boundary', () => {
    fs.writeFileSync(file, 'aaaa\nbbbb\n')
    make({ initialBytes: 5 }).poll()
    expect(lines).toEqual(['bbbb'])
  })

  it('follows a rotation (rename + new file) from the start of the new file', () => {
    fs.writeFileSync(file, 'old\n')
    make().poll()
    fs.renameSync(file, file + '.1')
    fs.writeFileSync(file, 'new1\nnew2\n')
    tail.poll()
    expect(lines).toEqual(['old', 'new1', 'new2'])
    expect(tail.status.rotations).toBe(1)
  })

  it('counts a rotation with a gap (file missing for a while) and reads the new file', () => {
    fs.writeFileSync(file, 'old\n')
    make().poll()
    fs.renameSync(file, file + '.1')
    tail.poll()
    expect(tail.status.present).toBe(false)
    fs.writeFileSync(file, 'new\n')
    tail.poll()
    expect(lines).toEqual(['old', 'new'])
    expect(tail.status.rotations).toBe(1)
  })

  it('follows a truncate (copytruncate)', () => {
    fs.writeFileSync(file, 'one\ntwo\n')
    make().poll()
    fs.truncateSync(file, 0)
    fs.appendFileSync(file, 'three\n')
    tail.poll()
    expect(lines).toEqual(['one', 'two', 'three'])
  })

  it('waits for a missing file and reads it completely once it appears', () => {
    make().poll()
    expect(tail.status.present).toBe(false)
    fs.writeFileSync(file, 'first\n')
    tail.poll()
    expect(lines).toEqual(['first'])
    expect(tail.status.present).toBe(true)
  })
})

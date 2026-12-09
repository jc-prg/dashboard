'use strict'

jest.mock('fs')
const fs = require('fs')
const yaml = require('js-yaml')

const { addItem, updateItem, deleteItem, generateId, slugify, validate } = require('../configWriter')

const SECRETS_PREFIX = '/app/config/secrets/'

function setItems(items) {
  fs.readFileSync.mockReturnValue(yaml.dump({ items }))
}

function getWrittenItems() {
  const calls = fs.writeFileSync.mock.calls
  if (!calls.length) return null
  return yaml.load(calls[calls.length - 1][1]).items
}

beforeEach(() => {
  jest.clearAllMocks()
  setItems([])
})

// ─── slugify ──────────────────────────────────────────────────────────────────

describe('slugify', () => {
  it('lowercases and trims', () => {
    expect(slugify('  Hello World  ')).toBe('hello-world')
  })

  it('replaces special chars with hyphens', () => {
    expect(slugify('Foo & Bar!')).toBe('foo-bar')
  })

  it('strips leading/trailing hyphens', () => {
    expect(slugify('--foo--')).toBe('foo')
  })

  it('collapses multiple separators', () => {
    expect(slugify('a   b')).toBe('a-b')
  })
})

// ─── generateId ───────────────────────────────────────────────────────────────

describe('generateId', () => {
  it('returns slugified name when id is free', () => {
    expect(generateId('My App', [])).toBe('my-app')
  })

  it('appends -2 when base id is taken', () => {
    expect(generateId('My App', ['my-app'])).toBe('my-app-2')
  })

  it('increments suffix until free', () => {
    expect(generateId('My App', ['my-app', 'my-app-2', 'my-app-3'])).toBe('my-app-4')
  })
})

// ─── validate ─────────────────────────────────────────────────────────────────

describe('validate', () => {
  const validBase = { name: 'App', url: 'http://app' }

  it('returns null for valid basic item', () => {
    expect(validate(validBase)).toBeNull()
  })

  it('requires name', () => {
    expect(validate({ url: 'http://app' })).toHaveProperty('name')
  })

  it('rejects whitespace-only name', () => {
    expect(validate({ name: '   ', url: 'http://app' })).toHaveProperty('name')
  })

  it('requires url for non-ssh-server items', () => {
    expect(validate({ name: 'App' })).toHaveProperty('url')
  })

  it('does not require url for ssh-server items', () => {
    const data = {
      name: 'Server',
      management: { type: 'ssh-server', host: 'h', user: 'u', ssh_key: `${SECRETS_PREFIX}key` },
    }
    expect(validate(data)).toBeNull()
  })

  it('rejects invalid category', () => {
    expect(validate({ ...validBase, category: 'invalid' })).toHaveProperty('category')
  })

  it('accepts valid categories', () => {
    for (const cat of ['project', 'server', 'tool']) {
      expect(validate({ ...validBase, category: cat })).toBeNull()
    }
  })

  it('rejects id with invalid characters', () => {
    expect(validate({ ...validBase, id: 'My App!' })).toHaveProperty('id')
  })

  it('accepts valid id', () => {
    expect(validate({ ...validBase, id: 'my-app-2' })).toBeNull()
  })

  it('rejects unknown management type', () => {
    const errors = validate({ ...validBase, management: { type: 'ftp' } })
    expect(errors['management.type']).toBeDefined()
  })

  it('requires server_id for ssh-compose', () => {
    const errors = validate({ ...validBase, management: { type: 'ssh-compose', compose_dir: '/app' } })
    expect(errors['management.server_id']).toBeDefined()
  })

  it('requires compose_dir for ssh-compose', () => {
    const errors = validate({ ...validBase, management: { type: 'ssh-compose', server_id: 'srv' } })
    expect(errors['management.compose_dir']).toBeDefined()
  })

  it('requires host/user/ssh_key for ssh-server', () => {
    const errors = validate({ name: 'Server', management: { type: 'ssh-server' } })
    expect(errors['management.host']).toBeDefined()
    expect(errors['management.user']).toBeDefined()
    expect(errors['management.ssh_key']).toBeDefined()
  })

  it('requires ssh_key to start with secrets prefix', () => {
    const errors = validate({ name: 'Server', management: { type: 'ssh-server', host: 'h', user: 'u', ssh_key: 'badpath' } })
    expect(errors['management.ssh_key']).toBeDefined()
  })

  it('accepts ssh_key with correct prefix', () => {
    const errors = validate({ name: 'Server', management: { type: 'ssh-server', host: 'h', user: 'u', ssh_key: `${SECRETS_PREFIX}mykey` } })
    expect(errors).toBeNull()
  })

  describe('storage_warnings', () => {
    const server = (storage_warnings) => ({
      name: 'Server',
      management: { type: 'ssh-server', host: 'h', user: 'u', ssh_key: `${SECRETS_PREFIX}k`, storage_warnings },
    })

    it('accepts valid thresholds', () => {
      expect(validate(server([{ mount: '/', percent: 90 }, { mount: 'C:\\', percent: 80 }]))).toBeNull()
    })

    it('accepts an empty list', () => {
      expect(validate(server([]))).toBeNull()
    })

    it('rejects a missing mount point', () => {
      expect(validate(server([{ mount: ' ', percent: 90 }]))['management.storage_warnings']).toBeDefined()
    })

    it('rejects out-of-range or non-integer percentages', () => {
      for (const percent of [0, 101, 50.5, 'abc', null]) {
        expect(validate(server([{ mount: '/', percent }]))['management.storage_warnings']).toBeDefined()
      }
    })

    it('validates cpu/memory thresholds and check interval', () => {
      const base = { name: 'Server', management: { type: 'ssh-server', host: 'h', user: 'u', ssh_key: `${SECRETS_PREFIX}k` } }
      const v = (extra) => validate({ ...base, management: { ...base.management, ...extra } })
      expect(v({ cpu_warning: 80, memory_warning: 90, check_interval: 60 })).toBeNull()
      expect(v({ cpu_warning: 0 })['management.cpu_warning']).toBeDefined()
      expect(v({ memory_warning: 101 })['management.memory_warning']).toBeDefined()
      expect(v({ check_interval: 5 })['management.check_interval']).toBeDefined()
      expect(v({ check_interval: 'abc' })['management.check_interval']).toBeDefined()
    })

    it('rejects duplicate mount points', () => {
      expect(validate(server([{ mount: '/', percent: 90 }, { mount: '/', percent: 80 }]))['management.storage_warnings']).toBeDefined()
    })
  })
})

// ─── addItem ──────────────────────────────────────────────────────────────────

describe('addItem', () => {
  it('adds a basic item and returns it', () => {
    const item = addItem({ name: 'App', url: 'http://app' })
    expect(item).toMatchObject({ id: 'app', name: 'App', url: 'http://app', category: 'project' })
    expect(getWrittenItems()).toHaveLength(1)
  })

  it('generates id from name when not provided', () => {
    const item = addItem({ name: 'My Service', url: 'http://svc' })
    expect(item.id).toBe('my-service')
  })

  it('uses provided id when given', () => {
    const item = addItem({ id: 'custom-id', name: 'App', url: 'http://app' })
    expect(item.id).toBe('custom-id')
  })

  it('throws 409 when id already exists', () => {
    setItems([{ id: 'app', name: 'Existing', url: 'http://app' }])
    const err = (() => { try { addItem({ id: 'app', name: 'New', url: 'http://new' }) } catch (e) { return e } })()
    expect(err.statusCode).toBe(409)
  })

  it('throws 400 with fields on validation failure', () => {
    const err = (() => { try { addItem({}) } catch (e) { return e } })()
    expect(err.statusCode).toBe(400)
    expect(err.fields).toHaveProperty('name')
  })

  it('appends to existing items', () => {
    setItems([{ id: 'existing', name: 'Existing', url: 'http://e' }])
    addItem({ name: 'New', url: 'http://new' })
    expect(getWrittenItems()).toHaveLength(2)
  })

  it('strips optional empty fields', () => {
    const item = addItem({ name: 'App', url: 'http://app', description: '', health_check: '' })
    expect(item).not.toHaveProperty('description')
    expect(item).not.toHaveProperty('health_check')
  })

  it('throws 400 when ssh-compose server_id not found', () => {
    const err = (() => {
      try {
        addItem({ name: 'App', url: 'http://app', management: { type: 'ssh-compose', server_id: 'ghost', compose_dir: '/app' } })
      } catch (e) { return e }
    })()
    expect(err.statusCode).toBe(400)
    expect(err.fields['management.server_id']).toBeDefined()
  })
})

describe('addItem storage_warnings', () => {
  it('stores trimmed thresholds as numbers', () => {
    addItem({
      name: 'Server',
      management: {
        type: 'ssh-server', host: 'h', user: 'u', ssh_key: `${SECRETS_PREFIX}k`,
        storage_warnings: [{ mount: ' /data ', percent: '85' }],
      },
    })
    expect(getWrittenItems()[0].management.storage_warnings).toEqual([{ mount: '/data', percent: 85 }])
  })

  it('omits storage_warnings when the list is empty', () => {
    addItem({
      name: 'Server',
      management: { type: 'ssh-server', host: 'h', user: 'u', ssh_key: `${SECRETS_PREFIX}k`, storage_warnings: [] },
    })
    expect(getWrittenItems()[0].management.storage_warnings).toBeUndefined()
  })
})

// ─── updateItem ───────────────────────────────────────────────────────────────

describe('updateItem', () => {
  beforeEach(() => {
    setItems([{ id: 'app', name: 'App', url: 'http://app', category: 'project' }])
  })

  it('updates an existing item', () => {
    const item = updateItem('app', { name: 'Updated App', url: 'http://updated' })
    expect(item).toMatchObject({ id: 'app', name: 'Updated App', url: 'http://updated' })
  })

  it('overwrites the item in the yaml', () => {
    updateItem('app', { name: 'Updated', url: 'http://updated' })
    const written = getWrittenItems()
    expect(written).toHaveLength(1)
    expect(written[0].name).toBe('Updated')
  })

  it('throws 404 when item not found', () => {
    const err = (() => { try { updateItem('ghost', { name: 'X', url: 'http://x' }) } catch (e) { return e } })()
    expect(err.statusCode).toBe(404)
  })

  it('throws 400 when attempting to change id', () => {
    const err = (() => { try { updateItem('app', { id: 'new-id', name: 'App', url: 'http://app' }) } catch (e) { return e } })()
    expect(err.statusCode).toBe(400)
    expect(err.message).toMatch(/cannot be changed/i)
  })

  it('throws 400 on validation failure', () => {
    const err = (() => { try { updateItem('app', { name: '' }) } catch (e) { return e } })()
    expect(err.statusCode).toBe(400)
  })
})

// ─── deleteItem ───────────────────────────────────────────────────────────────

describe('deleteItem', () => {
  beforeEach(() => {
    setItems([
      { id: 'app', name: 'App', url: 'http://app' },
      { id: 'other', name: 'Other', url: 'http://other' },
    ])
  })

  it('removes the item from the yaml', () => {
    deleteItem('app')
    const written = getWrittenItems()
    expect(written).toHaveLength(1)
    expect(written[0].id).toBe('other')
  })

  it('throws 404 when item not found', () => {
    const err = (() => { try { deleteItem('ghost') } catch (e) { return e } })()
    expect(err.statusCode).toBe(404)
  })
})

describe('validate icon_emoji', () => {
  const base = { name: 'X', url: 'http://x' }
  it.each(['🚀', '❤️', '👨‍💻', '🇩🇪', '1️⃣', '🏴󠁧󠁢󠁳󠁣󠁴󠁿'])('accepts %s', (e) => {
    expect(validate({ ...base, icon_emoji: e })).toBeNull()
  })
  it.each(['a', 'hello', '<b>', '🚀x', 123])('rejects %p', (e) => {
    expect(validate({ ...base, icon_emoji: e })).toEqual({ icon_emoji: 'must be a single emoji' })
  })
  it('treats empty icon_emoji as favicon', () => {
    expect(validate({ ...base, icon_emoji: '' })).toBeNull()
  })
})

describe('icon_invert_dark', () => {
  const { buildItem } = require('../configWriter')
  it('is only stored for favicon icons', () => {
    expect(buildItem({ name: 'X', url: 'http://x', icon_invert_dark: true }, 'x').icon_invert_dark).toBe(true)
    expect(buildItem({ name: 'X', url: 'http://x', icon_emoji: '🚀', icon_invert_dark: true }, 'x').icon_invert_dark).toBeUndefined()
    expect(buildItem({ name: 'X', url: 'http://x' }, 'x').icon_invert_dark).toBeUndefined()
  })
})

describe('icon_image', () => {
  const { buildItem } = require('../configWriter')
  const base = { name: 'X', url: 'http://x' }
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
  const pngUri = `data:image/png;base64,${PNG.toString('base64')}`

  it('accepts a PNG data URI and stores it with the sniffed type', () => {
    expect(validate({ ...base, icon_image: pngUri })).toBeNull()
    // Declared type is replaced by the real one
    const item = buildItem({ ...base, icon_image: `data:image/jpeg;base64,${PNG.toString('base64')}` }, 'x')
    expect(item.icon_image).toBe(pngUri)
  })
  it('accepts an SVG data URI', () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>').toString('base64')
    expect(validate({ ...base, icon_image: `data:image/svg+xml;base64,${svg}` })).toBeNull()
  })
  it.each([
    'http://example.com/icon.png',
    'data:text/html;base64,PGh0bWw+',
    `data:image/png;base64,${Buffer.from('not an image').toString('base64')}`,
    `data:image/png;base64,${Buffer.concat([PNG, Buffer.alloc(300 * 1024)]).toString('base64')}`,
    42,
  ])('rejects %p', (v) => {
    expect(validate({ ...base, icon_image: v })).toHaveProperty('icon_image')
  })
  it('is dropped when an emoji is set, and keeps invert-dark otherwise', () => {
    expect(buildItem({ ...base, icon_emoji: '🚀', icon_image: pngUri }, 'x').icon_image).toBeUndefined()
    const item = buildItem({ ...base, icon_image: pngUri, icon_invert_dark: true }, 'x')
    expect(item.icon_image).toBe(pngUri)
    expect(item.icon_invert_dark).toBe(true)
  })
})

describe('storage_monitoring', () => {
  const { buildItem } = require('../configWriter')
  const srv = (storage_monitoring) => ({
    name: 'S',
    management: { type: 'ssh-server', host: 'h', user: 'u', ssh_key: '/app/config/secrets/k', storage_monitoring },
  })

  it('accepts Linux and Windows paths with a GB limit', () => {
    expect(validate(srv([{ path: '/srv/my data', max_gb: 50 }, { path: 'D:\\Backups', max_gb: 0.5 }]))).toBeNull()
  })
  it.each([
    [[{ path: 'relative/path', max_gb: 1 }], 'must be absolute'],
    [[{ path: "/srv/it's", max_gb: 1 }], 'must be absolute'],
    [[{ path: '/srv/$(reboot)', max_gb: 1 }], 'must be absolute'],
    [[{ path: '/srv', max_gb: 0 }], 'greater than 0'],
    [[{ path: '/srv', max_gb: 'abc' }], 'greater than 0'],
    [[{ path: '/srv', max_gb: 1 }, { path: '/srv', max_gb: 2 }], 'listed twice'],
    ['nope', 'must be a list'],
  ])('rejects %p', (list, msg) => {
    expect(validate(srv(list))['management.storage_monitoring']).toContain(msg)
  })
  it('stores trimmed paths and numeric limits', () => {
    expect(buildItem(srv([{ path: ' /srv ', max_gb: '12.5' }]), 's').management.storage_monitoring)
      .toEqual([{ path: '/srv', max_gb: 12.5 }])
    expect(buildItem(srv([]), 's').management.storage_monitoring).toBeUndefined()
  })
  it('allows paths without a limit (measure only)', () => {
    expect(validate(srv([{ path: '/srv' }, { path: '/var', max_gb: '' }]))).toBeNull()
    expect(buildItem(srv([{ path: '/srv', max_gb: '' }]), 's').management.storage_monitoring).toEqual([{ path: '/srv' }])
  })
})

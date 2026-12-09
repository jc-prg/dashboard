'use strict'

const { getSecurityWarnings, refreshSecurityAlerts, _setOpenAlerts } = require('../securityAlerts')
const { validate, buildItem } = require('../configWriter')

const alert = (id, severity, sources, title = `alert ${id}`) => ({ id, severity, sources, title })

afterEach(() => { _setOpenAlerts([]); delete process.env.SECLOG_ITEM_MIN_SEVERITY; delete process.env.SECLOG_API_TOKEN })

describe('security warnings on items', () => {
  it('open alerts of the item sources (app or vhost, case-insensitive) become warnings', () => {
    _setOpenAlerts([
      alert(1, 'high', ['nextcloud-home'], 'Verdächtiger Login christoph@nextcloud-home'),
      alert(2, 'medium', ['proxy', 'Todo.Example.com']),
      alert(3, 'critical', ['host']),
    ])
    expect(getSecurityWarnings({ security_sources: ['nextcloud-home', 'todo.example.com'] })).toEqual([
      { type: 'security', alert_id: 1, severity: 'high', message: 'Security alert (HIGH): Verdächtiger Login christoph@nextcloud-home' },
      { type: 'security', alert_id: 2, severity: 'medium', message: 'Security alert (MEDIUM): alert 2' },
    ])
    expect(getSecurityWarnings({})).toEqual([])
  })

  it('alerts below SECLOG_ITEM_MIN_SEVERITY (default medium) do not warn', () => {
    _setOpenAlerts([alert(1, 'low', ['todo']), alert(2, 'info', ['todo'])])
    expect(getSecurityWarnings({ security_sources: ['todo'] })).toEqual([])
    process.env.SECLOG_ITEM_MIN_SEVERITY = 'low'
    expect(getSecurityWarnings({ security_sources: ['todo'] }).map(w => w.alert_id)).toEqual([1])
  })

  it('fetches open alerts with sources from seclog; when seclog is down there are no warnings', async () => {
    const realFetch = global.fetch
    process.env.SECLOG_API_TOKEN = 'tok'
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ alerts: [alert(5, 'high', ['todo'])] }) })
    await refreshSecurityAlerts()
    expect(global.fetch.mock.calls[0][0]).toMatch(/\/alerts\?status=open&limit=500&sources=1$/)
    expect(global.fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer tok')
    expect(getSecurityWarnings({ security_sources: ['todo'] })).toHaveLength(1)
    global.fetch = jest.fn().mockRejectedValue(new Error('down'))
    await refreshSecurityAlerts()
    expect(getSecurityWarnings({ security_sources: ['todo'] })).toEqual([])
    global.fetch = realFetch
  })
})

describe('security_sources in items.yml', () => {
  const base = { name: 'Todo', url: 'https://todo.example.com' }
  it('is validated, trimmed, lowercased and deduplicated', () => {
    expect(validate({ ...base, security_sources: ['todo', 'Todo.Example.com '] })).toBeNull()
    expect(buildItem({ ...base, security_sources: ['todo', ' Todo.Example.com', 'TODO'] }, 'todo').security_sources)
      .toEqual(['todo', 'todo.example.com'])
    expect(buildItem(base, 'todo')).not.toHaveProperty('security_sources')
    expect(validate({ ...base, security_sources: ['bad source!'] })).toHaveProperty('security_sources')
    expect(validate({ ...base, security_sources: 'todo' })).toHaveProperty('security_sources')
  })
})

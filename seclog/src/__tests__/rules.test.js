'use strict'

const { compileRules } = require('../rules/loader')
const { classify } = require('../rules/classify')

const base = (extra = {}) => ({ version: 1, lists: { bad: '^/x', users: ['a', 'b'] }, ...extra })

describe('rules loader', () => {
  it('rejects a summary with ip/user/path placeholders (mail texts)', () => {
    expect(() => compileRules(base({ detect: [{ id: 'r', type: 'threshold', match: { event: 'a.b' }, group_by: ['src_ip'],
      threshold: { count: 1, window: '1m' }, summary: 'from {{src_ip}}' }] }))).toThrow(/src_ip.*not allowed/)
  })

  it('rejects unknown types, duplicate ids, unknown lists and bad thresholds', () => {
    expect(() => compileRules(base({ detect: [{ id: 'r', type: 'magic' }] }))).toThrow(/unknown type/)
    expect(() => compileRules(base({ classify: [{ id: 'a', match: {}, drop: true }, { id: 'a', match: {}, drop: true }] }))).toThrow(/duplicate/)
    expect(() => compileRules(base({ classify: [{ id: 'a', match: { path_regex: '$nope' }, drop: true }] }))).toThrow(/unknown list/)
    expect(() => compileRules(base({ detect: [{ id: 'r', type: 'threshold', match: {}, group_by: ['x'], threshold: { count: 3, window: 'soon' } }] }))).toThrow(/window/)
    expect(() => compileRules({ version: 2 })).toThrow(/version/)
  })

  it('compiles sequence and new_value rules, rejects incomplete ones; requires: geo stays inactive', () => {
    const r = compileRules(base({ detect: [
      { id: 's', type: 'sequence', group_by: ['src_ip'], window: '30m', steps: [{ match: { event: 'auth.failed' }, min_count: 5 }, { match: { event: 'auth.success' } }] },
      { id: 'n', type: 'new_value', match: { event: 'auth.success' }, key: ['app', 'user', 'src_ip'] },
      { id: 'g', type: 'new_value', match: { event: 'auth.success' }, key: ['user', 'geo.country'], requires: 'geo' },
    ] }))
    expect(r.detect.map(d => [d.id, d.active])).toEqual([['s', true], ['n', true], ['g', false]])
    expect(r.detect[0]).toMatchObject({ windowMs: 1800e3, steps: [{ minCount: 5 }, { minCount: 1 }] })
    expect(r.detect[1].learningMs).toBe(14 * 86400e3)
    expect(r.detect[2].inactive_reason).toMatch(/GeoIP/)
    expect(() => compileRules(base({ detect: [{ id: 's', type: 'sequence', group_by: ['src_ip'], window: '30m', steps: [{ match: {} }] }] }))).toThrow(/two steps/)
    expect(() => compileRules(base({ detect: [{ id: 's', type: 'sequence', group_by: ['src_ip'], steps: [{ match: {} }, { match: {} }] }] }))).toThrow(/window/)
    expect(() => compileRules(base({ detect: [{ id: 'n', type: 'new_value', match: {} }] }))).toThrow(/key/)
  })

  it('loads the shipped config/seclog/security-rules.yml', () => {
    const { loadRulesFile } = require('../rules/loader')
    const r = loadRulesFile(require('path').join(__dirname, '../../../config/seclog/security-rules.yml'))
    expect(r.detect.find(d => d.id === 'auth-bruteforce-ip')).toMatchObject({ active: true, count: 10, windowMs: 300000 })
  })
})

describe('match + classify', () => {
  const rules = compileRules(base({
    classify: [
      { id: 'tag', match: { path_regex: '$bad', status: ['400-499'] }, add_tags: ['bad'] },
      { id: 'raise', match: { event: 'x.y', user: '$users' }, set: { severity: 'high', event: 'x.z' } },
      { id: 'lower', match: { event: 'x.z' }, set: { severity: 'low' } },
      { id: 'drop', match: { src_ip: ['10.0.0.1'] }, drop: true },
      { id: 'alarm', match: { tags: ['bad'] }, alert: true, summary: 'bad ({{app}})' },
    ],
  }))

  it('several fields are AND, lists are OR, $list resolves, status ranges', () => {
    const r = classify({ path: '/x/y', status: 404, tags: [] }, rules)
    expect(r.event.tags).toEqual(['bad'])
    expect(r.alerts.map(a => a.id)).toEqual(['alarm'])
    expect(classify({ path: '/x/y', status: 200, tags: [] }, rules).event.tags).toEqual([])
  })

  it('raises severity but never lowers it', () => {
    const r = classify({ event: 'x.y', user: 'b', severity: 'low' }, rules)
    expect(r.event).toMatchObject({ event: 'x.z', severity: 'high' })
    expect(r.event.data.rule_ids).toEqual(['raise', 'lower'])
  })

  it('drops events', () => {
    expect(classify({ src_ip: '10.0.0.1' }, rules).event).toBeNull()
  })
})

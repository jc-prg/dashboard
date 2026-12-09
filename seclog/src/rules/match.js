'use strict'

const { getField } = require('../util')

// Compiles a match block (concept 04, "match-Syntax"):
//   field: value | [values]      -> equality, a list means OR
//   field_regex: 'regex'         -> regex on the field
//   status: [400-499, 444]       -> numbers or ranges
//   tags: [a, b]                 -> event has at least one of the tags
//   $name                        -> value from `lists`
// Several fields mean AND.
function resolve(value, lists, ruleId) {
  if (typeof value === 'string' && value.startsWith('$')) {
    const name = value.slice(1)
    if (!(name in lists)) throw new Error(`${ruleId}: unknown list "${value}"`)
    return lists[name]
  }
  if (Array.isArray(value)) return value.flatMap(v => {
    const r = resolve(v, lists, ruleId)
    return Array.isArray(r) ? r : [r]
  })
  return value
}

function compileStatus(values, ruleId) {
  const list = Array.isArray(values) ? values : [values]
  return list.map(v => {
    if (typeof v === 'number') return [v, v]
    const m = /^(\d{3})(?:-(\d{3}))?$/.exec(String(v).trim())
    if (!m) throw new Error(`${ruleId}: invalid status "${v}"`)
    return [Number(m[1]), Number(m[2] || m[1])]
  })
}

function compileMatch(match, lists, ruleId) {
  if (!match || typeof match !== 'object' || Array.isArray(match)) throw new Error(`${ruleId}: match must be an object`)
  const tests = Object.entries(match).map(([key, rawValue]) => {
    const value = resolve(rawValue, lists, ruleId)
    if (key.endsWith('_regex')) {
      const field = key.slice(0, -'_regex'.length)
      let re
      try {
        re = new RegExp(Array.isArray(value) ? value.join('|') : String(value), 'i')
      } catch (err) {
        throw new Error(`${ruleId}: invalid regex in ${key}: ${err.message}`)
      }
      return ev => { const v = getField(ev, field); return typeof v === 'string' && re.test(v) }
    }
    if (key === 'status') {
      const ranges = compileStatus(value, ruleId)
      return ev => Number.isInteger(ev.status) && ranges.some(([a, b]) => ev.status >= a && ev.status <= b)
    }
    if (key === 'tags') {
      const wanted = (Array.isArray(value) ? value : [value]).map(String)
      return ev => Array.isArray(ev.tags) && ev.tags.some(t => wanted.includes(t))
    }
    const allowed = (Array.isArray(value) ? value : [value]).map(v => (v === null ? null : String(v)))
    return ev => {
      const v = getField(ev, key)
      return allowed.includes(v === undefined || v === null ? null : String(v))
    }
  })
  return ev => tests.every(t => t(ev))
}

module.exports = { compileMatch, resolve }

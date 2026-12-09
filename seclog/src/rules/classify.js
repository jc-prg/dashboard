'use strict'

const { maxSeverity } = require('../util')

// Stage 1: per event. Sets event/severity (severity is only raised, never lowered: an app's
// severity is a suggestion), adds tags, drops events, or requests an immediate alert.
// -> { event: <event> | null (dropped), alerts: [rule] }
function classify(ev, rules) {
  const alerts = []
  const hits = []
  for (const rule of rules?.classify || []) {
    if (!rule.test(ev)) continue
    hits.push(rule.id)
    if (rule.drop) return { event: null, alerts: [] }
    if (rule.set?.event) ev.event = rule.set.event
    if (rule.set?.severity) ev.severity = maxSeverity(ev.severity, rule.set.severity)
    if (rule.add_tags) ev.tags = [...new Set([...(ev.tags || []), ...rule.add_tags])]
    if (rule.alert) alerts.push(rule)
  }
  if (hits.length) ev.data = { ...(ev.data || {}), rule_ids: hits }
  return { event: ev, alerts }
}

module.exports = { classify }

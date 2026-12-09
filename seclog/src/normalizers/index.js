'use strict'

const { normalizeNginxJson } = require('./nginxJson')
const { normalizeJournal } = require('./journal')
const { normalizeNextcloud } = require('./nextcloud')
const { normalizeSecEvent } = require('./secEvent')

// normalizer(line, ctx) -> { event?, stats?, heartbeat?, error? }
const NORMALIZERS = {
  'nginx-json': normalizeNginxJson,
  journal: normalizeJournal,
  nextcloud: normalizeNextcloud,
  secevent: normalizeSecEvent,
}

module.exports = { NORMALIZERS }

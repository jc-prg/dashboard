'use strict'

// Removes secrets and personal data from request paths before anything is kept
// (concept 02, "Regeln für die Felder"). Used for the raw view (P1) and later for the DB (P2).

const LIMITS = { path: 512, ua: 256, msg: 512 }

const PATH_RULES = [
  // Nextcloud public shares: /s/<token>, /index.php/s/<token>
  [/^((?:\/index\.php)?\/s\/)[^/]+(.*)$/, (m, pre) => `${pre}[token]`],
  // WebDAV file paths: keep the user, drop file names
  [/^(\/remote\.php\/dav\/files\/[^/]+\/).+$/, (m, pre) => `${pre}[path]`],
  [/^(\/remote\.php\/webdav\/).+$/, (m, pre) => `${pre}[path]`],
]

function cut(value, max) {
  if (typeof value !== 'string') return value
  return value.length > max ? value.slice(0, max) : value
}

// "/a/b?token=x" -> { path: "/a/b", has_query: true }
function splitUri(uri) {
  if (typeof uri !== 'string') return { path: '', has_query: false }
  const i = uri.indexOf('?')
  return i === -1 ? { path: uri, has_query: false } : { path: uri.slice(0, i), has_query: true }
}

function redactPath(path, extraRules = []) {
  let out = path
  for (const [re, fn] of [...PATH_RULES, ...extraRules]) {
    if (re.test(out)) { out = out.replace(re, fn); break }
  }
  return cut(out, LIMITS.path)
}

module.exports = { splitUri, redactPath, cut, LIMITS }

'use strict'

// Removes secrets and personal data before anything is stored (concept 02, "Regeln für die Felder").

const LIMITS = { path: 512, ua: 256, msg: 512, user: 128, field: 256 }

// built-in patterns (Nextcloud); more via `lists.redact_paths` in security-rules.yml
const BUILTIN_PATH_RULES = [
  { re: /^((?:\/index\.php)?\/s\/)[^/]+.*$/, replace: '$1[token]' },
  { re: /^(\/remote\.php\/dav\/files\/[^/]+\/).+$/, replace: '$1[path]' },
  { re: /^(\/remote\.php\/webdav\/).+$/, replace: '$1[path]' },
]

function cut(value, max) {
  if (typeof value !== 'string') return value
  return value.length > max ? value.slice(0, max) : value
}

// "/a/b?token=x" -> { path: "/a/b", has_query: true }
function splitUri(uri) {
  if (typeof uri !== 'string') return { path: null, has_query: false }
  const i = uri.indexOf('?')
  return i === -1 ? { path: uri, has_query: false } : { path: uri.slice(0, i), has_query: true }
}

// extraRules: [{ re: RegExp, replace: '$1[x]' }] (compiled by the rules loader)
function redactPath(path, extraRules = []) {
  if (typeof path !== 'string') return path
  let out = path
  for (const { re, replace } of [...BUILTIN_PATH_RULES, ...extraRules]) {
    if (re.test(out)) { out = out.replace(re, replace); break }
  }
  return cut(out, LIMITS.path)
}

// sudo "COMMAND=/usr/bin/mysql -pgeheim" -> "/usr/bin/mysql" (arguments often contain secrets)
function sudoProgram(command) {
  if (typeof command !== 'string') return null
  const prog = command.trim().split(/\s+/)[0]
  return prog ? cut(prog, LIMITS.field) : null
}

module.exports = { splitUri, redactPath, sudoProgram, cut, LIMITS }

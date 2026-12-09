'use strict'

// default severities from the event catalog (concept 02)
const DEFAULT_SEVERITY = {
  'auth.success': 'info',
  'auth.failed': 'low',
  'auth.2fa_failed': 'low',
  'auth.locked': 'medium',
  'auth.logout': 'info',
  'authz.denied': 'medium',
  'admin.change': 'medium',
  'account.change': 'medium',
  'http.unauthorized': 'info',
  'http.forbidden': 'info',
  'http.scan': 'low',
  'http.recon': 'low',
  'http.ratelimited': 'low',
  'http.error': 'low',
  'input.rejected': 'medium',
  'fw.unexpected_port': 'high',
  'ssh.login': 'info',
  'priv.sudo': 'info',
  'f2b.ban': 'info',
  'f2b.unban': 'info',
  'source.silent': 'medium',
  'seclog.error': 'medium',
}

module.exports = { DEFAULT_SEVERITY }

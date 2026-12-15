'use strict'

// GET /api/shutdown-setup/:os → install.sh (linux | macos) that prepares a server for the
// announced shutdown of its power switch (sudoers rule, dialog prerequisites);
// GET /api/shutdown-setup/:os/uninstall → uninstall.sh that undoes it
const { Router } = require('express')
const { setupScript } = require('../shutdownAnnounce')

const router = Router()

function sendScript(req, res, kind) {
  const script = setupScript(req.params.os, kind)
  if (!script) return res.status(404).json({ error: 'Unknown operating system' })
  res.set('Content-Type', 'text/x-shellscript; charset=utf-8')
  res.set('Content-Disposition', `attachment; filename="${kind}.sh"`)
  res.set('Cache-Control', 'no-store')
  res.send(script)
}

router.get('/:os', (req, res) => sendScript(req, res, 'install'))
router.get('/:os/uninstall', (req, res) => sendScript(req, res, 'uninstall'))

module.exports = router

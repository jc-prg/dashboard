'use strict'

// GET /api/shutdown-setup/:os → install.sh (linux | macos) that prepares a server for the
// announced shutdown of its power switch (sudoers rule, dialog prerequisites)
const { Router } = require('express')
const { setupScript } = require('../shutdownAnnounce')

const router = Router()

router.get('/:os', (req, res) => {
  const script = setupScript(req.params.os)
  if (!script) return res.status(404).json({ error: 'Unknown operating system' })
  res.set('Content-Type', 'text/x-shellscript; charset=utf-8')
  res.set('Content-Disposition', 'attachment; filename="install.sh"')
  res.set('Cache-Control', 'no-store')
  res.send(script)
})

module.exports = router

'use strict'

jest.mock('../config', () => ({ ...jest.requireActual('../config'), loadConfig: jest.fn() }))
jest.mock('../ssh', () => ({ runSshCommand: jest.fn() }))
jest.mock('../auditLog')

const express = require('express')
const request = require('supertest')
const { loadConfig } = require('../config')
const { runSshCommand } = require('../ssh')
const itemsRouter = require('../routes/items')
const shutdownSetupRouter = require('../routes/shutdownSetup')

const mgmt = { type: 'ssh-server', host: '10.0.0.5', user: 'u', ssh_key: '/k', os: 'linux' }
const nas = { id: 'nas', name: 'NAS', category: 'server', management: mgmt, power_switch: { gateway_id: 'zb', device: 'P' } }
const win = { ...nas, id: 'win', management: { ...mgmt, os: 'windows' } }

const api = express()
api.use('/api/shutdown-setup', shutdownSetupRouter)
api.use('/api/items', itemsRouter)

beforeEach(() => {
  loadConfig.mockReturnValue([nas, win])
  runSshCommand.mockReset()
})

describe('GET /api/shutdown-setup/:os', () => {
  it.each([['linux', /zenity/], ['macos', /System Events/]])('serves install.sh for %s', async (os, re) => {
    const res = await request(api).get(`/api/shutdown-setup/${os}`)
    expect(res.status).toBe(200)
    expect(res.headers['content-disposition']).toBe('attachment; filename="install.sh"')
    expect(res.text).toMatch(/^#!\/bin\/sh/)
    expect(res.text).toMatch(re)
  })

  it.each([['linux', /zenity/], ['macos', /sshd-keygen-wrapper/]])('serves uninstall.sh for %s', async (os, re) => {
    const res = await request(api).get(`/api/shutdown-setup/${os}/uninstall`)
    expect(res.status).toBe(200)
    expect(res.headers['content-disposition']).toBe('attachment; filename="uninstall.sh"')
    expect(res.text).toMatch(/^#!\/bin\/sh/)
    expect(res.text).toMatch(/sudo rm -f "\$RULE"/)
    expect(res.text).toMatch(re)
  })

  it('rejects other systems', async () => {
    expect((await request(api).get('/api/shutdown-setup/windows')).status).toBe(404)
    expect((await request(api).get('/api/shutdown-setup/windows/uninstall')).status).toBe(404)
  })
})

describe('POST /api/items/:id/shutdown-test', () => {
  it('runs the announcement in test mode and reports what was shown', async () => {
    runSshCommand.mockResolvedValue({ code: 0, stdout: 'users: u\ngui: dialog shown (u, wayland)\nconsole: announced\nresult: test-done (timeout)', stderr: '' })
    const res = await request(api).post('/api/items/nas/shutdown-test')
    expect(res.status).toBe(200)
    expect(res.body.output).toBe('desktop: dialog shown (u, wayland); terminals: announced')
    expect(runSshCommand).toHaveBeenCalledWith(expect.objectContaining({ command: 'sh -s -- 15 test', stdin: expect.any(String) }))
  })

  it('reports a cancel in the dialog as a successful test', async () => {
    runSshCommand.mockResolvedValue({ code: 3, stdout: 'gui: dialog shown (u, x11)\nresult: cancelled (desktop)', stderr: '' })
    const res = await request(api).post('/api/items/nas/shutdown-test')
    expect(res.status).toBe(200)
    expect(res.body.output).toMatch(/cancelled \(desktop\)/)
  })

  it('refuses windows servers and reports SSH errors', async () => {
    expect((await request(api).post('/api/items/win/shutdown-test')).status).toBe(400)
    runSshCommand.mockRejectedValue(new Error('SSH connection timeout'))
    const res = await request(api).post('/api/items/nas/shutdown-test')
    expect(res.status).toBe(502)
    expect(res.body.error).toMatch(/timeout/)
  })
})

'use strict'

jest.mock('../config')
jest.mock('../actions', () => ({
  ...jest.requireActual('../actions'),
  executeAction: jest.fn(),
}))
jest.mock('../auditLog')

const express = require('express')
const request = require('supertest')
const { loadConfig } = require('../config')
const { executeAction } = require('../actions')
const actionsRouter = require('../routes/actions')

const server = { id: 'srv', name: 'Server', management: { type: 'ssh-server', host: '10.0.0.1', user: 'admin', ssh_key: '/k' } }
const app = { id: 'app', name: 'App', management: { type: 'ssh-compose', server_id: 'srv', compose_dir: '/opt/app' } }

const api = express()
api.use('/api/items', actionsRouter)

beforeEach(() => {
  loadConfig.mockReturnValue([server, app])
  executeAction.mockReset()
})

async function waitForJob(jobId) {
  for (let i = 0; i < 50; i++) {
    const res = await request(api).get(`/api/items/app/action-jobs/${jobId}`)
    if (res.body.status !== 'running') return res
    await new Promise(r => setTimeout(r, 10))
  }
  throw new Error('job did not finish')
}

describe('POST /:id/action/:action', () => {
  it('returns 202 with a running job immediately, before the action has finished', async () => {
    let finish
    executeAction.mockReturnValue(new Promise(r => { finish = r }))
    const res = await request(api).post('/api/items/app/action/start')
    expect(res.status).toBe(202)
    expect(res.body).toMatchObject({ id: 'app', action: 'start', status: 'running' })

    const pending = await request(api).get(`/api/items/app/action-jobs/${res.body.jobId}`)
    expect(pending.body.status).toBe('running')

    finish({ success: true, output: 'started' })
    const done = await waitForJob(res.body.jobId)
    expect(done.body).toMatchObject({ status: 'done', success: true, output: 'started' })
  })

  it('reports failures through the job with paths stripped', async () => {
    executeAction.mockRejectedValue(new Error("ENOENT, open '/app/config/secrets/key'"))
    const res = await request(api).post('/api/items/app/action/stop')
    const done = await waitForJob(res.body.jobId)
    expect(done.body).toMatchObject({ status: 'done', success: false })
    expect(done.body.error).not.toMatch(/secrets/)
  })

  it('rejects actions not available for the management type synchronously', async () => {
    const res = await request(api).post('/api/items/app/action/reboot')
    expect(res.status).toBe(400)
    expect(executeAction).not.toHaveBeenCalled()
  })

  it('returns 404 for an unknown job', async () => {
    const res = await request(api).get('/api/items/app/action-jobs/nope')
    expect(res.status).toBe(404)
  })
})

describe('POST /:id/switches/:device/:state', () => {
  const zigbee = require('../zigbee')
  const gw = { id: 'zb', name: 'Zigbee', category: 'zigbee-gateway', zigbee: {} }
  const powered = { ...server, power_switch: { gateway_id: 'zb', device: 'Plug 1' } }

  beforeEach(() => {
    loadConfig.mockReturnValue([powered, app, gw])
  })
  afterEach(() => jest.restoreAllMocks())

  async function waitForZbJob(jobId) {
    for (let i = 0; i < 50; i++) {
      const res = await request(api).get(`/api/items/zb/action-jobs/${jobId}`)
      if (res.body.status !== 'running') return res
      await new Promise(r => setTimeout(r, 10))
    }
    throw new Error('job did not finish')
  }

  it('starts a power job for a configured switch', async () => {
    const spy = jest.spyOn(zigbee, 'switchPower').mockResolvedValue({ success: true, output: 'Plug 1 switched off' })
    const res = await request(api).post('/api/items/zb/switches/Plug%201/off')
    expect(res.status).toBe(202)
    expect(res.body).toMatchObject({ id: 'zb', action: 'power-off', status: 'running' })
    const done = await waitForZbJob(res.body.jobId)
    expect(done.body).toMatchObject({ success: true, output: 'Plug 1 switched off' })
    expect(spy).toHaveBeenCalledWith(gw, 'Plug 1', false, expect.any(Array))
  })

  it('reports failures through the job', async () => {
    jest.spyOn(zigbee, 'switchPower').mockRejectedValue(new Error('Gateway is not connected'))
    const res = await request(api).post('/api/items/zb/switches/Plug%201/on')
    const done = await waitForZbJob(res.body.jobId)
    expect(done.body).toMatchObject({ success: false, error: 'Gateway is not connected' })
  })

  it('rejects unknown states, unknown switches and non-gateway items', async () => {
    expect((await request(api).post('/api/items/zb/switches/Plug%201/toggle')).status).toBe(400)
    expect((await request(api).post('/api/items/zb/switches/Other/on')).status).toBe(404)
    expect((await request(api).post('/api/items/srv/switches/Plug%201/on')).status).toBe(400)
  })
})

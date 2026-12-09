'use strict'

jest.mock('nodemailer')
const nodemailer = require('nodemailer')
const { createTransport, sendMail } = require('../mailer')

describe('mailer', () => {
  let sent
  beforeEach(() => {
    sent = jest.fn().mockResolvedValue({})
    nodemailer.createTransport.mockReset().mockReturnValue({ sendMail: sent })
  })

  it.each([
    [{ SMTP_PORT: '587' }, false],
    [{ SMTP_PORT: '465' }, true],
    [{ SMTP_PORT: '465', SMTP_SECURE: 'false' }, false],
    [{ SMTP_PORT: '2525', SMTP_SECURE: 'true' }, true],
  ])('%j -> secure %s', (env, secure) => {
    createTransport({ SMTP_HOST: 'smtp.test', ...env })
    expect(nodemailer.createTransport).toHaveBeenCalledWith(expect.objectContaining({ host: 'smtp.test', secure, requireTLS: !secure }))
  })

  it('sends a plain text mail, from falls back to SMTP_USER', async () => {
    await sendMail({ to: 'a@example.com', subject: 'S', text: 'T' }, { SMTP_HOST: 'h', SMTP_USER: 'u@example.com' })
    expect(sent).toHaveBeenCalledWith({ from: 'u@example.com', to: 'a@example.com', subject: 'S', text: 'T' })
  })

  it('2FA code mail goes through the mailer to TWO_FA_EMAIL', async () => {
    process.env.TWO_FA_EMAIL = 'admin@example.com'
    const { sendCodeEmail } = require('../twoFactor')
    await sendCodeEmail('123456')
    expect(sent).toHaveBeenCalledWith(expect.objectContaining({ to: 'admin@example.com', subject: 'Dashboard login code',
      text: expect.stringContaining('123456') }))
  })
})

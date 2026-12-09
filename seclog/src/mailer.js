'use strict'

// SMTP transport from the environment (SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS, SMTP_FROM).
// Copy of backend/src/mailer.js with the same interface (concept security-logging 05, "Mailversand").
// Keep both in sync; a shared package (dashboard/shared/) only if the duplication starts to hurt.
const nodemailer = require('nodemailer')

function createTransport(env = process.env) {
  const port = parseInt(env.SMTP_PORT || '587', 10)
  // SMTP_SECURE: 'true' = direct SSL (port 465), 'false' = STARTTLS (port 587)
  // Defaults to auto-detect: true for 465, false otherwise
  const secure = env.SMTP_SECURE !== undefined
    ? env.SMTP_SECURE === 'true'
    : port === 465
  return nodemailer.createTransport({
    host: env.SMTP_HOST,
    port,
    secure,
    requireTLS: !secure, // force STARTTLS when not using direct SSL
    auth: {
      user: env.SMTP_USER,
      pass: env.SMTP_PASS,
    },
  })
}

// plain text mails only
async function sendMail({ to, subject, text }, env = process.env) {
  await createTransport(env).sendMail({
    from: env.SMTP_FROM || env.SMTP_USER,
    to,
    subject,
    text,
  })
}

module.exports = { createTransport, sendMail }

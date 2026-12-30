const nodemailer = require('nodemailer');
const { isTruthy } = require('../middleware/validate')
const observability = require('./observability')
let sgMail = null
const hasSendGrid = !!(process.env.SENDGRID_API_KEY && String(process.env.SENDGRID_API_KEY).trim())
if (hasSendGrid) {
  try {
    sgMail = require('@sendgrid/mail')
    sgMail.setApiKey(process.env.SENDGRID_API_KEY)
  } catch (e) {
    // If @sendgrid/mail is not installed, fall back to nodemailer
    sgMail = null
  }
}

// create transporter from environment variables
const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST || 'smtp.mailtrap.io',
  port: process.env.SMTP_PORT ? parseInt(process.env.SMTP_PORT) : 587,
  auth: {
    user: process.env.SMTP_USER || process.env.MAILTRAP_USER || '',
    pass: process.env.SMTP_PASS || process.env.MAILTRAP_PASS || ''
  }
});

function getSmtpCreds() {
  const user = process.env.SMTP_USER || process.env.MAILTRAP_USER || ''
  const pass = process.env.SMTP_PASS || process.env.MAILTRAP_PASS || ''
  const configured = !!(String(user).trim() && String(pass).trim())
  return { user, pass, configured }
}

function getEmailProviderPreference() {
  // Supported values: 'smtp' | 'sendgrid'. Anything else => auto.
  return String(process.env.EMAIL_PROVIDER || '').trim().toLowerCase()
}

async function sendViaSendGrid({ to, subject, html }) {
  if (!sgMail) throw new Error('SendGrid not configured')
  const from = process.env.MAIL_FROM || 'no-reply@example.com'
  const fromName = process.env.MAIL_FROM_NAME || 'CxMa.io'
  const msg = {
    to,
    from: fromName ? { email: from, name: fromName } : from,
    subject,
    html,
  }
  const [resp] = await sgMail.send(msg)
  return { accepted: [to], messageId: resp?.headers?.['x-message-id'] || 'sendgrid' }
}

async function sendViaSmtp({ to, subject, html }) {
  return transporter.sendMail({
    from: process.env.MAIL_FROM || 'no-reply@example.com',
    to,
    subject,
    html,
  })
}

async function sendEmailBestEffort({ to, subject, html }) {
  const pref = getEmailProviderPreference()
  const smtp = getSmtpCreds()
  const canSmtp = smtp.configured
  const canSendGrid = !!sgMail

  if (pref === 'sendgrid') {
    try {
      return await sendViaSendGrid({ to, subject, html })
    } catch (e) {
      if (canSmtp) return await sendViaSmtp({ to, subject, html })
      throw e
    }
  }

  if (pref === 'smtp') {
    try {
      return await sendViaSmtp({ to, subject, html })
    } catch (e) {
      if (canSendGrid) return await sendViaSendGrid({ to, subject, html })
      throw e
    }
  }

  // Auto: prefer SMTP when configured; fall back to SendGrid.
  if (canSmtp) {
    try {
      return await sendViaSmtp({ to, subject, html })
    } catch (e) {
      if (canSendGrid) return await sendViaSendGrid({ to, subject, html })
      throw e
    }
  }
  if (canSendGrid) return await sendViaSendGrid({ to, subject, html })

  const err = new Error('No email provider configured (set SMTP_* or SENDGRID_API_KEY)')
  err.code = 'EMAIL_NOT_CONFIGURED'
  throw err
}

const escapeHtml = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

async function sendInviteEmail({ to, inviterName, projectName, acceptUrl }) {
  if (isTruthy(process.env.DISABLE_EMAIL)) {
    try {
      const fs = require('fs')
      const path = require('path')
      const outDir = path.join(__dirname, '..', 'tmp')
      if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true })
      const file = path.join(outDir, 'emails.log')
      const record = { to, inviterName, projectName, acceptUrl, ts: new Date().toISOString(), disabled: true, kind: 'invite' }
      fs.appendFileSync(file, JSON.stringify(record) + '\n')
      console.info('[mailer] DISABLE_EMAIL enabled; invite written to', file)
    } catch (e) {
      console.warn('[mailer] DISABLE_EMAIL enabled; failed to write invite to local log')
    }
    return { accepted: [to], messageId: `disabled-invite-${Date.now()}` }
  }
  // During tests we don't want to attempt real SMTP connections; short-circuit.
  if (process.env.NODE_ENV === 'test') {
    // Record payload via a test helper so tests can assert on it without making network calls
    try {
      // require the test spy dynamically to avoid load-time dependency when not testing
      // path is relative to backend-api/utils
      // eslint-disable-next-line global-require
      const mailSpy = require('../tests/mailSpy');
      mailSpy.push({ to, inviterName, projectName, acceptUrl, ts: new Date().toISOString() });
    } catch (e) {
      // If the spy cannot be required, fall back to global (legacy)
      global.__sentEmails = global.__sentEmails || [];
      global.__sentEmails.push({ to, inviterName, projectName, acceptUrl, ts: new Date().toISOString() });
    }
    // mimic nodemailer's info object minimally
    return { accepted: [to], messageId: 'test-message-id' };
  }
  const html = `
    <p>Hello,</p>
    <p>${escapeHtml(inviterName)} has invited you to join the project <strong>${escapeHtml(projectName)}</strong>.</p>
    <p><a href="${acceptUrl}">Open the invitation</a> to create your account, or sign in if you have one, and accept.</p>
    <p>This link is only for you. It confirms that this email address is yours, so please don't forward it.</p>
  `;

  // If SMTP credentials are not provided, write invites to a local dev log
  const smtpUser = process.env.SMTP_USER || process.env.MAILTRAP_USER || '';
  const smtpPass = process.env.SMTP_PASS || process.env.MAILTRAP_PASS || '';
  const hasSmtp = !!(String(smtpUser).trim() && String(smtpPass).trim())
  if (!hasSmtp && !sgMail) {
    try {
      const fs = require('fs')
      const path = require('path')
      const outDir = path.join(__dirname, '..', 'tmp')
      if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true })
      const file = path.join(outDir, 'emails.log')
      const record = { to, inviterName, projectName, acceptUrl, html, ts: new Date().toISOString() }
      fs.appendFileSync(file, JSON.stringify(record) + '\n')
      console.info('[mailer] Email provider not configured; invite written to', file)
      return { accepted: [to], messageId: `local-log-${Date.now()}` }
    } catch (e) {
      console.error('failed to write invite to local log', e)
      // Fall through to attempt send which will likely fail and be caught below
    }
  }

  try {
    return await sendEmailBestEffort({ to, subject: `Invitation to join project: ${projectName}`, html })
  } catch (err) {
    // Ship the failure to error tracking so prod outages are visible. The
    // local log write below remains for dev; in prod the file lives on
    // ephemeral App Service disk and would disappear on restart.
    try { observability.captureException(err, { kind: 'mail.invite', to, projectName }) } catch (_) { /* ignore */ }
    try {
      const fs = require('fs')
      const path = require('path')
      const outDir = path.join(__dirname, '..', 'tmp')
      if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true })
      const file = path.join(outDir, 'emails.log')
      const record = { to, inviterName, projectName, acceptUrl, html, ts: new Date().toISOString(), error: String(err) }
      fs.appendFileSync(file, JSON.stringify(record) + '\n')
      console.error('[mailer] sendMail failed; wrote invite to', file)
    } catch (e) {
      console.error('failed to write invite to local log after send failure', e)
    }
    throw err
  }
}

async function sendResetEmail({ to, name, resetUrl, expiresMinutes }) {
  if (isTruthy(process.env.DISABLE_EMAIL)) {
    try {
      const fs = require('fs')
      const path = require('path')
      const outDir = path.join(__dirname, '..', 'tmp')
      if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true })
      const file = path.join(outDir, 'emails.log')
      const record = { to, name, resetUrl, expiresMinutes, ts: new Date().toISOString(), disabled: true, kind: 'reset' }
      fs.appendFileSync(file, JSON.stringify(record) + '\n')
      console.info('[mailer] DISABLE_EMAIL enabled; reset email written to', file)
    } catch (e) {
      console.warn('[mailer] DISABLE_EMAIL enabled; failed to write reset email to local log')
    }
    return { accepted: [to], messageId: `disabled-reset-${Date.now()}` }
  }
  if (process.env.NODE_ENV === 'test') {
    try {
      // eslint-disable-next-line global-require
      const mailSpy = require('../tests/mailSpy');
      mailSpy.push({ to, name, resetUrl, expiresMinutes, ts: new Date().toISOString() });
    } catch (e) {
      global.__sentEmails = global.__sentEmails || [];
      global.__sentEmails.push({ to, name, resetUrl, expiresMinutes, ts: new Date().toISOString() });
    }
    return { accepted: [to], messageId: 'test-reset-message' };
  }

  const humanizeMinutes = (mins) => {
    const m = Number(mins)
    if (!Number.isFinite(m) || m <= 0) return ''
    if (m % 60 === 0) {
      const h = m / 60
      return h === 1 ? '1 hour' : `${h} hours`
    }
    return m === 1 ? '1 minute' : `${m} minutes`
  }

  const expiresText = expiresMinutes ? humanizeMinutes(expiresMinutes) : ''

  const html = `
    <p>Hello ${name || ''},</p>
    <p>We received a request to reset your password. Click the link below to set a new password:</p>
    <p><a href="${resetUrl}">Reset your password</a></p>
    ${expiresText ? `<p>This link is valid for ${expiresText}.</p>` : ''}
    <p>If you didn't request this, you can safely ignore this email.</p>
  `;

  const smtpUser = process.env.SMTP_USER || process.env.MAILTRAP_USER || '';
  const smtpPass = process.env.SMTP_PASS || process.env.MAILTRAP_PASS || '';
  const hasSmtp = !!(String(smtpUser).trim() && String(smtpPass).trim())
  if (!hasSmtp && !sgMail) {
    try {
      const fs = require('fs');
      const path = require('path');
      const outDir = path.join(__dirname, '..', 'tmp');
      if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
      const file = path.join(outDir, 'emails.log');
      const record = { to, name, resetUrl, expiresMinutes, html, ts: new Date().toISOString() };
      fs.appendFileSync(file, JSON.stringify(record) + '\n');
      console.info('[mailer] Email provider not configured; reset email written to', file);
      return { accepted: [to], messageId: `local-log-reset-${Date.now()}` };
    } catch (e) {
      console.error('failed to write reset email to local log', e);
    }
  }

  try {
    return await sendEmailBestEffort({ to, subject: 'Reset your password', html })
  } catch (err) {
    try { observability.captureException(err, { kind: 'mail.reset', to }) } catch (_) { /* ignore */ }
    try {
      const fs = require('fs');
      const path = require('path');
      const outDir = path.join(__dirname, '..', 'tmp');
      if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
      const file = path.join(outDir, 'emails.log');
      const record = { to, name, resetUrl, expiresMinutes, html, ts: new Date().toISOString(), error: String(err) };
      fs.appendFileSync(file, JSON.stringify(record) + '\n');
      console.error('[mailer] reset sendMail failed; wrote invite to', file);
    } catch (e) {
      console.error('failed to write reset email to local log after send failure', e);
    }
    throw err;
  }
}

async function sendSupportAccessPinEmail({ to, requesterEmail, pin, expiresMinutes = 10 }) {
  if (isTruthy(process.env.DISABLE_EMAIL)) {
    try {
      const fs = require('fs')
      const path = require('path')
      const outDir = path.join(__dirname, '..', 'tmp')
      if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true })
      const file = path.join(outDir, 'emails.log')
      const record = { to, requesterEmail, pin, expiresMinutes, ts: new Date().toISOString(), disabled: true, kind: 'support_access_pin' }
      fs.appendFileSync(file, JSON.stringify(record) + '\n')
      console.info('[mailer] DISABLE_EMAIL enabled; support access PIN written to', file)
    } catch (e) {
      console.warn('[mailer] DISABLE_EMAIL enabled; failed to write support access PIN to local log')
    }
    return { accepted: [to], messageId: `disabled-support-pin-${Date.now()}` }
  }
  if (process.env.NODE_ENV === 'test') {
    try {
      // eslint-disable-next-line global-require
      const mailSpy = require('../tests/mailSpy');
      mailSpy.push({ to, requesterEmail, pin, expiresMinutes, ts: new Date().toISOString(), kind: 'support_access_pin' });
    } catch (e) {
      global.__sentEmails = global.__sentEmails || [];
      global.__sentEmails.push({ to, requesterEmail, pin, expiresMinutes, ts: new Date().toISOString(), kind: 'support_access_pin' });
    }
    return { accepted: [to], messageId: 'test-support-pin' };
  }

  const html = `
    <p>Hello,</p>
    <p>An admin (${requesterEmail || 'CxMa.io'}) is requesting access to your profile to provide support.</p>
    <p><strong>Your access PIN is: ${String(pin)}</strong></p>
    <p>This PIN expires in ${Number(expiresMinutes) || 10} minutes.</p>
    <p>If you did not request support, you can ignore this email.</p>
  `;

  const smtpUser = process.env.SMTP_USER || process.env.MAILTRAP_USER || '';
  const smtpPass = process.env.SMTP_PASS || process.env.MAILTRAP_PASS || '';
  const hasSmtp = !!(String(smtpUser).trim() && String(smtpPass).trim())
  if (!hasSmtp && !sgMail) {
    try {
      const fs = require('fs');
      const path = require('path');
      const outDir = path.join(__dirname, '..', 'tmp');
      if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
      const file = path.join(outDir, 'emails.log');
      const record = { to, requesterEmail, pin, expiresMinutes, html, ts: new Date().toISOString(), kind: 'support_access_pin' };
      fs.appendFileSync(file, JSON.stringify(record) + '\n');
      console.info('[mailer] Email provider not configured; support access PIN written to', file);
      return { accepted: [to], messageId: `local-log-support-pin-${Date.now()}` };
    } catch (e) {
      console.error('failed to write support access PIN to local log', e);
    }
  }

  try {
    return await sendEmailBestEffort({ to, subject: 'CxMa.io support access PIN', html })
  } catch (err) {
    // Do NOT include the PIN in the captured extras — that's the very
    // secret the email is trying to deliver. Same goes for the rendered
    // HTML.
    try { observability.captureException(err, { kind: 'mail.support_access_pin', to, requesterEmail }) } catch (_) { /* ignore */ }
    try {
      const fs = require('fs');
      const path = require('path');
      const outDir = path.join(__dirname, '..', 'tmp');
      if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
      const file = path.join(outDir, 'emails.log');
      const record = { to, requesterEmail, pin, expiresMinutes, html, ts: new Date().toISOString(), error: String(err), kind: 'support_access_pin' };
      fs.appendFileSync(file, JSON.stringify(record) + '\n');
      console.error('[mailer] support access PIN send failed; wrote to', file);
    } catch (e) {
      console.error('failed to write support access PIN to local log after send failure', e);
    }
    throw err;
  }
}

/** Tells Cxma what the AI included in plans has cost this month. */
function sendAiSpendingAlert({ to, percent, spent, limit, month }) {
  if (process.env.NODE_ENV === 'test') {
    require('../tests/mailSpy').push({ to, kind: 'ai-spending', percent, spent, limit, month })
    return Promise.resolve()
  }
  const stopped = percent >= 100 ? '<p>Included AI is now paused for every project until next month, or until the limit is raised.</p>' : ''
  return sendEmailBestEffort({
    to,
    subject: `Included AI has used ${percent}% of its ${month} limit`,
    html: `<p>Included AI has cost $${spent.toFixed(2)} of the $${limit.toFixed(2)} limit for ${month}.</p>${stopped}`,
  })
}

module.exports = { sendAiSpendingAlert, sendInviteEmail, sendResetEmail, sendSupportAccessPinEmail };

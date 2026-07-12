const nodemailer = require('nodemailer');

let transporter = null;
function getTransporter() {
  if (transporter) return transporter;

  if (!process.env.SMTP_HOST) {
    console.warn('[email] SMTP_HOST is not set — verification emails will be logged to the console instead of sent.');
    return null;
  }

  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true', // true for port 465, false for 587/25
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS
    }
  });
  return transporter;
}

async function sendVerificationEmail(toEmail, username, token) {
  const verifyUrl = `${process.env.FRONTEND_URL}/verify.html?token=${encodeURIComponent(token)}`;
  const subject = 'Verify your Rune account';
  const text =
    `Hi ${username},\n\n` +
    `Confirm this is your email address to finish setting up your Rune account:\n\n` +
    `${verifyUrl}\n\n` +
    `This link expires in 24 hours. If you didn't create a Rune account, you can ignore this email.\n`;
  const html =
    `<p>Hi ${escapeHtml(username)},</p>` +
    `<p>Confirm this is your email address to finish setting up your Rune account:</p>` +
    `<p><a href="${verifyUrl}">${verifyUrl}</a></p>` +
    `<p>This link expires in 24 hours. If you didn't create a Rune account, you can ignore this email.</p>`;

  const t = getTransporter();
  if (!t) {
    // No SMTP configured yet (e.g. local dev) — print the link so you can still test the flow.
    console.log(`[email] Verification link for ${toEmail}: ${verifyUrl}`);
    return;
  }

  await t.sendMail({
    from: process.env.MAIL_FROM || 'Rune <no-reply@example.com>',
    to: toEmail,
    subject,
    text,
    html
  });
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

module.exports = { sendVerificationEmail };

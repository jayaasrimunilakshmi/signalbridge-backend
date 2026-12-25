import { SendEmailCommand } from '@aws-sdk/client-ses';
import nodemailer from 'nodemailer';
import { getAwsStatus, getSesClient } from '../config/aws.js';

const devEmailOutbox = [];
let cachedTransportKey = '';
let cachedTransporter = null;

const escapeHtml = (v) =>
  String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function getDevEmailOutbox() {
  return devEmailOutbox.slice(-20);
}

export function resolveFrontendOrigin() {
  const configured = String(process.env.FRONTEND_URL || '')
    .trim()
    .replace(/\/+$/, '');
  if (configured) return configured;
  if (process.env.NODE_ENV === 'production') {
    return 'https://signalbridge-frontend.vercel.app';
  }
  return 'http://localhost:5173';
}

function normalizeSmtpPassword(rawPass, host) {
  const str = String(rawPass || '');
  // Gmail App Passwords are 16 letters often copied as "xxxx xxxx xxxx xxxx"
  if (
    host === 'smtp.gmail.com' &&
    /^[a-z]{4}\s+[a-z]{4}\s+[a-z]{4}\s+[a-z]{4}$/i.test(str.trim())
  ) {
    return str.replace(/\s+/g, '');
  }
  return str;
}

function readSmtpConfig() {
  const smtpUrl = String(process.env.SMTP_URL || '').trim();
  const serviceHint = String(
    process.env.SMTP_SERVICE || process.env.EMAIL_SERVICE || ''
  )
    .trim()
    .toLowerCase();
  const user = String(
    process.env.SMTP_USER ||
      process.env.EMAIL_USER ||
      process.env.GMAIL_USER ||
      process.env.GMAIL_EMAIL ||
      process.env.MAIL_USER ||
      ''
  ).trim();
  const rawPass =
    process.env.SMTP_PASS ||
    process.env.EMAIL_PASS ||
    process.env.EMAIL_PASSWORD ||
    process.env.GMAIL_APP_PASSWORD ||
    process.env.GMAIL_PASS ||
    process.env.GMAIL_PASSWORD ||
    process.env.MAIL_PASS ||
    '';

  let host = String(
    process.env.SMTP_HOST || process.env.EMAIL_HOST || process.env.MAIL_HOST || ''
  ).trim();

  if (
    !host &&
    (serviceHint === 'gmail' ||
      Boolean(process.env.GMAIL_USER || process.env.GMAIL_EMAIL || process.env.GMAIL_APP_PASSWORD) ||
      user.toLowerCase().endsWith('@gmail.com') ||
      user.toLowerCase().endsWith('@googlemail.com'))
  ) {
    host = 'smtp.gmail.com';
  }

  const port = Number(process.env.SMTP_PORT || process.env.EMAIL_PORT || process.env.MAIL_PORT || 587);
  const secureEnv = process.env.SMTP_SECURE || process.env.EMAIL_SECURE;
  const secure = secureEnv ? secureEnv === 'true' : port === 465;
  const pass = normalizeSmtpPassword(rawPass, host);

  const from = String(
    process.env.SMTP_FROM ||
      process.env.EMAIL_FROM ||
      process.env.MAIL_FROM ||
      process.env.AWS_SES_FROM_EMAIL ||
      user ||
      ''
  ).trim();

  const configured = Boolean(smtpUrl || (host && user && pass) || (host && !user && port));

  return {
    configured,
    smtpUrl,
    host,
    port,
    secure,
    user,
    pass,
    from: from || user,
  };
}

export function getEmailConfigStatus() {
  const smtp = readSmtpConfig();
  const aws = getAwsStatus();

  if (smtp.configured) {
    return {
      configured: true,
      provider: 'smtp',
      host: smtp.host || 'smtp-url',
      port: smtp.port,
      fromConfigured: Boolean(smtp.from),
    };
  }

  if (aws.sesConfigured) {
    return {
      configured: true,
      provider: 'aws-ses',
      fromConfigured: true,
    };
  }

  return {
    configured: false,
    provider: process.env.NODE_ENV === 'production' ? 'unconfigured' : 'local-dev-fallback',
    fromConfigured: false,
  };
}

function getSmtpTransporter(smtp) {
  if (!smtp.configured) return null;
  const fingerprint = `${smtp.smtpUrl ? 'url' : `${smtp.host}:${smtp.port}:${smtp.secure}`}:${smtp.user}:${Boolean(smtp.pass)}`;
  if (!cachedTransporter || cachedTransportKey !== fingerprint) {
    cachedTransporter = smtp.smtpUrl
      ? nodemailer.createTransport(smtp.smtpUrl)
      : nodemailer.createTransport({
          host: smtp.host,
          port: smtp.port,
          secure: smtp.secure,
          connectionTimeout: 10000,
          greetingTimeout: 10000,
          socketTimeout: 15000,
          ...(smtp.user ? { auth: { user: smtp.user, pass: smtp.pass } } : {}),
        });
    cachedTransportKey = fingerprint;
  }
  return cachedTransporter;
}

/**
 * Sends transactional email via configured SMTP (Nodemailer/Gmail) or Amazon SES,
 * or safely records to local dev outbox during local/test execution.
 * Never claims email delivery succeeded in production when no provider is configured.
 */
export async function sendTransactionalEmail({ to, subject, htmlBody, textBody, previewMeta = {} }) {
  const smtp = readSmtpConfig();
  if (smtp.configured) {
    try {
      const transporter = getSmtpTransporter(smtp);
      const fromAddress = smtp.from || smtp.user || 'no-reply@signalbridge.local';
      const info = await transporter.sendMail({
        from: fromAddress.includes('<') ? fromAddress : `SignalBridge <${fromAddress}>`,
        to,
        subject,
        text: textBody,
        html: htmlBody,
      });
      return {
        delivered: true,
        provider: 'smtp',
        previewOnly: false,
        messageId: info.messageId,
      };
    } catch (err) {
      console.error('[SMTP] Email delivery failed:', err.message);
      const status = getAwsStatus();
      if (!status.sesConfigured) {
        return {
          delivered: false,
          provider: 'smtp',
          previewOnly: false,
          error: 'Email delivery failed via configured SMTP server. Verify your Gmail address, 16-character App Password, host, and port.',
        };
      }
    }
  }

  const status = getAwsStatus();
  const sesClient = getSesClient();

  if (sesClient && status.sesConfigured) {
    try {
      const command = new SendEmailCommand({
        Source: status.sesFromEmail,
        Destination: { ToAddresses: [to] },
        Message: {
          Subject: { Data: subject, Charset: 'UTF-8' },
          Body: {
            Html: { Data: htmlBody, Charset: 'UTF-8' },
            Text: { Data: textBody, Charset: 'UTF-8' },
          },
        },
      });
      const response = await sesClient.send(command);
      return {
        delivered: true,
        provider: 'aws-ses',
        previewOnly: false,
        messageId: response.MessageId,
      };
    } catch (err) {
      console.error('[SES] Email delivery failed:', err.message);
      return {
        delivered: false,
        provider: 'aws-ses',
        previewOnly: false,
        error: 'Email delivery failed via Amazon SES.',
      };
    }
  }

  // Local development / automated test fallback
  const record = {
    to,
    subject,
    textBody,
    previewMeta,
    provider: 'local-dev-fallback',
    createdAt: new Date().toISOString(),
  };

  if (process.env.NODE_ENV !== 'production') {
    devEmailOutbox.push(record);
    if (devEmailOutbox.length > 50) devEmailOutbox.shift();
    if (process.env.NODE_ENV !== 'test') {
      console.info(`[Email:DevFallback] To=${to} Subject="${subject}" Meta=${JSON.stringify(previewMeta)}`);
    }
    return {
      delivered: true,
      provider: 'local-dev-fallback',
      previewOnly: true,
    };
  }

  console.error(
    '[Email] Verification email not sent: set SMTP_HOST=smtp.gmail.com, SMTP_PORT=587, SMTP_USER, SMTP_PASS (Gmail App Password), and SMTP_FROM on the server.'
  );
  return {
    delivered: false,
    provider: 'unconfigured',
    previewOnly: true,
    error: 'Email verification service is not configured on the server.',
  };
}

export async function sendVerificationEmail({ to, name, verificationToken }) {
  const frontendUrl = resolveFrontendOrigin();
  const verifyUrl = `${frontendUrl}/verify-email?token=${encodeURIComponent(verificationToken)}`;

  return sendTransactionalEmail({
    to,
    subject: 'Verify your SignalBridge account',
    textBody:
      `Hello ${name},\n\n` +
      `Please verify your SignalBridge email address by opening:\n${verifyUrl}\n\n` +
      `Or paste this verification token on the Verify Email page:\n${verificationToken}\n\n` +
      `This token expires in 24 hours.`,
    htmlBody: `
      <div style="font-family: Arial, sans-serif; color: #172033; max-width: 560px;">
        <h2 style="color: #101D35;">Verify your SignalBridge account</h2>
        <p>Hello ${escapeHtml(name)},</p>
        <p>Thank you for registering with SignalBridge. Confirm your email address to activate your account:</p>
        <p><a href="${verifyUrl}" style="display:inline-block;padding:12px 20px;background:#2563EB;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:bold;">Verify Email</a></p>
        <p style="font-size:12px;color:#475569;word-break:break-all;">Or open this link in your browser: <a href="${verifyUrl}">${escapeHtml(verifyUrl)}</a></p>
        <div style="margin:16px 0;padding:12px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;">
          <p style="margin:0 0 6px;font-size:12px;color:#475569;">If asked for a verification token on the Verify Email page, paste:</p>
          <code style="font-size:12px;word-break:break-all;color:#0f172a;">${escapeHtml(verificationToken)}</code>
        </div>
        <p style="font-size:12px;color:#475569;">This verification link and token expire in 24 hours. If you did not create this account, you can safely ignore this email.</p>
      </div>
    `,
    previewMeta: { type: 'verify-email', verifyUrl },
  });
}

export async function sendPasswordResetEmail({ to, name, resetToken }) {
  const frontendUrl = resolveFrontendOrigin();
  const resetUrl = `${frontendUrl}/reset-password?token=${encodeURIComponent(resetToken)}`;

  return sendTransactionalEmail({
    to,
    subject: 'SignalBridge Password Reset Request',
    textBody: `Hello ${name},\n\nA password reset was requested for your SignalBridge account. Open this link within 30 minutes:\n${resetUrl}\n\nIf you did not request this, ignore this email.`,
    htmlBody: `
      <div style="font-family: Arial, sans-serif; color: #172033; max-width: 560px;">
        <h2 style="color: #101D35;">Reset your SignalBridge password</h2>
        <p>Hello ${escapeHtml(name)},</p>
        <p>Use the button below to choose a new password. This single-use link expires in 30 minutes.</p>
        <p><a href="${resetUrl}" style="display:inline-block;padding:12px 20px;background:#101D35;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:bold;">Reset Password</a></p>
        <p style="font-size:12px;color:#475569;">If you did not request a password reset, no action is needed.</p>
      </div>
    `,
    previewMeta: { type: 'reset-password', resetUrl },
  });
}

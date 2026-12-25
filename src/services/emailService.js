import { SendEmailCommand } from '@aws-sdk/client-ses';
import nodemailer from 'nodemailer';
import { getAwsStatus, getSesClient } from '../config/aws.js';

const devEmailOutbox = [];
let cachedTransportKey = '';
let cachedTransporter = null;

const SMTP_HARD_DEADLINE_MS = 7000;
const HTTP_EMAIL_TIMEOUT_MS = 8000;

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
  if (
    host === 'smtp.gmail.com' &&
    /^[a-z]{4}\s+[a-z]{4}\s+[a-z]{4}\s+[a-z]{4}$/i.test(str.trim())
  ) {
    return str.replace(/\s+/g, '');
  }
  return str;
}

function readHttpEmailConfig() {
  const brevoKey = String(process.env.BREVO_API_KEY || '').trim();
  const resendKey = String(process.env.RESEND_API_KEY || '').trim();
  const sendgridKey = String(process.env.SENDGRID_API_KEY || '').trim();

  const genericFrom = String(
    process.env.EMAIL_FROM ||
      process.env.SMTP_FROM ||
      process.env.MAIL_FROM ||
      process.env.AWS_SES_FROM_EMAIL ||
      process.env.SMTP_USER ||
      process.env.EMAIL_USER ||
      process.env.GMAIL_USER ||
      ''
  ).trim();

  if (brevoKey && genericFrom) {
    return {
      configured: true,
      provider: 'brevo-api',
      apiKey: brevoKey,
      from: genericFrom,
    };
  }

  if (resendKey) {
    const resendFrom = String(
      process.env.RESEND_FROM_EMAIL || genericFrom || 'onboarding@resend.dev'
    ).trim();
    return {
      configured: true,
      provider: 'resend-api',
      apiKey: resendKey,
      from: resendFrom,
    };
  }

  if (sendgridKey && genericFrom) {
    return {
      configured: true,
      provider: 'sendgrid-api',
      apiKey: sendgridKey,
      from: genericFrom,
    };
  }

  return { configured: false, provider: null };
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
  const httpEmail = readHttpEmailConfig();
  if (httpEmail.configured) {
    return {
      configured: true,
      provider: httpEmail.provider,
      transportType: 'https',
      fromConfigured: Boolean(httpEmail.from),
    };
  }

  const aws = getAwsStatus();
  if (aws.sesConfigured) {
    return {
      configured: true,
      provider: 'aws-ses',
      transportType: 'https',
      fromConfigured: true,
    };
  }

  const smtp = readSmtpConfig();
  if (smtp.configured) {
    return {
      configured: true,
      provider: 'smtp',
      transportType: 'smtp',
      host: smtp.host || 'smtp-url',
      port: smtp.port,
      fromConfigured: Boolean(smtp.from),
    };
  }

  return {
    configured: false,
    provider: process.env.NODE_ENV === 'production' ? 'unconfigured' : 'local-dev-fallback',
    transportType: 'fallback',
    fromConfigured: false,
  };
}

function getSmtpTransporter(smtp) {
  if (!smtp.configured) return null;
  const fingerprint = `${smtp.smtpUrl ? 'url' : `${smtp.host}:${smtp.port}:${smtp.secure}`}:${smtp.user}:${Boolean(smtp.pass)}`;
  if (!cachedTransporter || cachedTransportKey !== fingerprint) {
    if (cachedTransporter?.close) {
      try {
        cachedTransporter.close();
      } catch {
        // ignore close error
      }
    }
    cachedTransporter = smtp.smtpUrl
      ? nodemailer.createTransport(smtp.smtpUrl)
      : nodemailer.createTransport({
          host: smtp.host,
          port: smtp.port,
          secure: smtp.secure,
          family: 4,
          connectionTimeout: 5000,
          greetingTimeout: 5000,
          socketTimeout: 6500,
          ...(smtp.user ? { auth: { user: smtp.user, pass: smtp.pass } } : {}),
        });
    cachedTransportKey = fingerprint;
  }
  return cachedTransporter;
}

function parseSenderIdentity(rawFrom = '') {
  const trimmed = String(rawFrom).trim();
  const angleMatch = trimmed.match(/^(.*)<([^>]+)>$/);
  if (angleMatch) {
    return {
      name: angleMatch[1].trim().replace(/^["']|["']$/g, '') || 'SignalBridge',
      email: angleMatch[2].trim(),
    };
  }
  return { name: 'SignalBridge', email: trimmed };
}

async function sendViaHttpApi(httpConfig, { to, subject, htmlBody, textBody }) {
  const sender = parseSenderIdentity(httpConfig.from);
  let url = '';
  let headers = { 'Content-Type': 'application/json' };
  let payload = null;

  if (httpConfig.provider === 'brevo-api') {
    url = 'https://api.brevo.com/v3/smtp/email';
    headers['api-key'] = httpConfig.apiKey;
    payload = {
      sender: { name: sender.name, email: sender.email },
      to: [{ email: to }],
      subject,
      htmlContent: htmlBody,
      textContent: textBody,
    };
  } else if (httpConfig.provider === 'resend-api') {
    url = 'https://api.resend.com/emails';
    headers.Authorization = `Bearer ${httpConfig.apiKey}`;
    payload = {
      from: `${sender.name} <${sender.email}>`,
      to: [to],
      subject,
      html: htmlBody,
      text: textBody,
    };
  } else if (httpConfig.provider === 'sendgrid-api') {
    url = 'https://api.sendgrid.com/v3/mail/send';
    headers.Authorization = `Bearer ${httpConfig.apiKey}`;
    payload = {
      personalizations: [{ to: [{ email: to }] }],
      from: { email: sender.email, name: sender.name },
      subject,
      content: [
        { type: 'text/plain', value: textBody },
        { type: 'text/html', value: htmlBody },
      ],
    };
  }

  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(HTTP_EMAIL_TIMEOUT_MS),
    });

    const rawText = await resp.text().catch(() => '');
    if (!resp.ok) {
      let apiMsg = `HTTP ${resp.status}`;
      try {
        const parsed = JSON.parse(rawText);
        apiMsg = parsed?.message || parsed?.errors?.[0]?.message || apiMsg;
      } catch {
        // non-JSON response
      }
      console.error(`[Email:${httpConfig.provider}] Delivery failed (${resp.status}): ${apiMsg}`);
      return {
        delivered: false,
        provider: httpConfig.provider,
        previewOnly: false,
        error: `Email API (${httpConfig.provider}) rejected delivery (${apiMsg}). Verify sender identity and API key.`,
      };
    }

    let messageId = '';
    try {
      const parsed = JSON.parse(rawText);
      messageId = parsed?.messageId || parsed?.id || '';
    } catch {
      // SendGrid returns 202 empty body
    }

    return {
      delivered: true,
      provider: httpConfig.provider,
      previewOnly: false,
      ...(messageId ? { messageId } : {}),
    };
  } catch (err) {
    console.error(`[Email:${httpConfig.provider}] Request error: ${err.message}`);
    return {
      delivered: false,
      provider: httpConfig.provider,
      previewOnly: false,
      error: `Email API (${httpConfig.provider}) connection error: ${err.message}`,
    };
  }
}

/**
 * Sends transactional email via HTTPS Email API (Brevo / Resend / SendGrid),
 * Amazon SES, or Nodemailer SMTP (with fast timeout guard so Render free tier never hangs HTTP requests).
 */
export async function sendTransactionalEmail({ to, subject, htmlBody, textBody, previewMeta = {} }) {
  // 1. Prefer HTTPS Email APIs (Port 443 — never blocked on Render Free tier)
  const httpConfig = readHttpEmailConfig();
  if (httpConfig.configured) {
    const httpResult = await sendViaHttpApi(httpConfig, { to, subject, htmlBody, textBody });
    if (httpResult.delivered) return httpResult;
    if (!getAwsStatus().sesConfigured && !readSmtpConfig().configured) {
      return httpResult;
    }
  }

  // 2. Amazon SES (HTTPS API)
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
      if (!readSmtpConfig().configured) {
        return {
          delivered: false,
          provider: 'aws-ses',
          previewOnly: false,
          error: 'Email delivery failed via Amazon SES.',
        };
      }
    }
  }

  // 3. Nodemailer SMTP (works locally and on Render Paid plans; fast-fails on blocked Free-tier SMTP ports)
  const smtp = readSmtpConfig();
  if (smtp.configured) {
    let deadlineTimer;
    try {
      const transporter = getSmtpTransporter(smtp);
      const fromAddress = smtp.from || smtp.user || 'no-reply@signalbridge.local';
      const sendPromise = transporter.sendMail({
        from: fromAddress.includes('<') ? fromAddress : `SignalBridge <${fromAddress}>`,
        to,
        subject,
        text: textBody,
        html: htmlBody,
      });

      const deadlinePromise = new Promise((_, reject) => {
        deadlineTimer = setTimeout(() => {
          const timeoutErr = new Error('Connection timeout');
          timeoutErr.code = 'ETIMEDOUT';
          reject(timeoutErr);
        }, SMTP_HARD_DEADLINE_MS);
      });

      const info = await Promise.race([sendPromise, deadlinePromise]);
      return {
        delivered: true,
        provider: 'smtp',
        previewOnly: false,
        messageId: info.messageId,
      };
    } catch (err) {
      const isTimeout =
        err?.code === 'ETIMEDOUT' ||
        err?.code === 'ESOCKET' ||
        /timeout|timed out/i.test(String(err?.message || ''));

      if (cachedTransporter?.close) {
        try {
          cachedTransporter.close();
        } catch {
          // ignore
        }
      }
      cachedTransporter = null;
      cachedTransportKey = '';

      console.error(
        `[SMTP] Email delivery failed (${smtp.host || 'smtp-url'}:${smtp.port}, code=${err?.code || 'UNKNOWN'}): ${err?.message}`
      );
      if (isTimeout) {
        console.warn(
          '[SMTP] Hint: Render Free web services block outbound SMTP ports (25, 465, 587). Use an HTTPS email API on port 443 (BREVO_API_KEY, RESEND_API_KEY, SENDGRID_API_KEY, or Amazon SES) or upgrade Render to a paid instance.'
        );
      }

      return {
        delivered: false,
        provider: 'smtp',
        previewOnly: false,
        error: isTimeout
          ? 'SMTP connection timed out. Render Free tier blocks outbound SMTP ports (25/465/587) — configure an HTTPS email API (BREVO_API_KEY, RESEND_API_KEY, or SENDGRID_API_KEY) on Render or upgrade instance.'
          : 'Email delivery failed via configured SMTP server. Check SMTP credentials, host, and port.',
      };
    } finally {
      if (deadlineTimer) clearTimeout(deadlineTimer);
    }
  }

  // 4. Local development / automated test fallback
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
    '[Email] Verification email not sent: configure an HTTPS email API (BREVO_API_KEY / RESEND_API_KEY / SENDGRID_API_KEY / AWS SES) on Render Free tier, or SMTP_HOST/SMTP_USER/SMTP_PASS on paid hosting.'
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

import { SendEmailCommand } from '@aws-sdk/client-ses';
import { getAwsStatus, getSesClient } from '../config/aws.js';

const devEmailOutbox = [];

const escapeHtml = (v) =>
  String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function getDevEmailOutbox() {
  return devEmailOutbox.slice(-20);
}

/**
 * Sends transactional email via Amazon SES when configured,
 * or safely records to local dev outbox when AWS credentials are unavailable.
 */
export async function sendTransactionalEmail({ to, subject, htmlBody, textBody, previewMeta = {} }) {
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
        messageId: response.MessageId,
      };
    } catch (err) {
      console.error('[SES] Email delivery failed:', err.message);
      return {
        delivered: false,
        provider: 'aws-ses',
        error: 'Email delivery failed via Amazon SES.',
      };
    }
  }

  // Local development fallback (does not pretend SES delivered an email)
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
  }

  return {
    delivered: true,
    provider: 'local-dev-fallback',
    previewOnly: true,
  };
}

export async function sendVerificationEmail({ to, name, verificationToken }) {
  const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5173';
  const verifyUrl = `${frontendUrl}/verify-email?token=${encodeURIComponent(verificationToken)}`;

  return sendTransactionalEmail({
    to,
    subject: 'Verify your SignalBridge account',
    textBody: `Hello ${name},\n\nPlease verify your SignalBridge email address by opening:\n${verifyUrl}\n\nThis link expires in 24 hours.`,
    htmlBody: `
      <div style="font-family: Arial, sans-serif; color: #172033; max-width: 560px;">
        <h2 style="color: #101D35;">Verify your SignalBridge account</h2>
        <p>Hello ${escapeHtml(name)},</p>
        <p>Thank you for registering with SignalBridge. Please confirm your email address to activate your account:</p>
        <p><a href="${verifyUrl}" style="display:inline-block;padding:12px 20px;background:#2563EB;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:bold;">Verify Email</a></p>
        <p style="font-size:12px;color:#475569;">This verification link expires in 24 hours. If you did not create this account, you can safely ignore this email.</p>
      </div>
    `,
    previewMeta: { type: 'verify-email', verifyUrl },
  });
}

export async function sendPasswordResetEmail({ to, name, resetToken }) {
  const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5173';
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

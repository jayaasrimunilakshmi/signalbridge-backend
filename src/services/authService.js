import bcrypt from 'bcryptjs';
import { v4 as uuidv4 } from 'uuid';
import { User } from '../models/User.js';
import { Session } from '../models/Session.js';
import { AppError } from '../utils/AppError.js';
import {
  generateOpaqueToken,
  hashToken,
  parseDurationMs,
  signAuthJwt,
} from '../utils/crypto.js';
import { recordActivity } from '../utils/auditLogger.js';
import {
  getEmailConfigStatus,
  sendPasswordResetEmail,
  sendVerificationEmail,
} from './emailService.js';

const BCRYPT_ROUNDS = 12;
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000;
const VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 30 * 60 * 1000;

export async function registerUser(input, ipAddress = '') {
  // Never allow admin role self-registration
  if (input.role === 'admin') {
    throw new AppError('Administrator registration is not permitted.', 403, 'ROLE_NOT_ALLOWED');
  }

  const existing = await User.findOne({ email: input.email }).lean();
  if (existing) {
    throw new AppError(
      'An account with this email address already exists. Please sign in or reset your password.',
      409,
      'REGISTRATION_CONFLICT'
    );
  }

  const passwordHash = await bcrypt.hash(input.password, BCRYPT_ROUNDS);
  const rawVerificationToken = generateOpaqueToken(32);
  const verificationTokenHash = hashToken(rawVerificationToken);

  // Contest demo only: lets judges sign in without email (SES sandbox).
  const autoVerify = process.env.DEMO_AUTO_VERIFY === 'true';

  const isResponder = ['volunteer', 'police', 'ambulance', 'rescue'].includes(input.role);

  const user = await User.create({
    name: input.name,
    email: input.email,
    phone: input.phone || '',
    passwordHash,
    role: input.role,
    isEmailVerified: autoVerify,
    accountStatus: autoVerify ? 'active' : 'pending_verification',
    preferredLanguage: input.preferredLanguage || 'en',
    acceptedTermsAt: new Date(),
    volunteerStatus: input.role === 'volunteer' ? 'pending' : 'none',
    responderVerificationStatus: isResponder ? 'pending' : 'none',
    volunteerSkills: isResponder ? input.volunteerSkills || [] : [],
    trainingCertifications: isResponder ? input.trainingCertifications || [] : [],
    department: isResponder ? input.department || '' : '',
    badgeReference: isResponder ? input.badgeReference || '' : '',
    volunteerAvailability: 'offline',
    connectivityStatus: 'offline',
    serviceArea: isResponder ? input.serviceArea || '' : '',
    emailVerificationTokenHash: verificationTokenHash,
    emailVerificationExpires: new Date(Date.now() + VERIFICATION_TTL_MS),
  });

  const emailResult = autoVerify
    ? { delivered: true, provider: 'auto-verified-demo', previewOnly: false }
    : await sendVerificationEmail({
        to: user.email,
        name: user.name,
        verificationToken: rawVerificationToken,
      });

  await recordActivity({
    actorId: user._id,
    actorRole: user.role,
    action: 'USER_REGISTERED',
    entityType: 'Auth',
    entityId: user._id.toString(),
    metadata: {
      role: user.role,
      emailProvider: emailResult.provider,
      emailDelivered: Boolean(emailResult.delivered),
    },
    ipAddress,
  });

  return {
    user: user.toSafeJSON(),
    emailVerificationRequired: !user.isEmailVerified,
    emailDelivery: {
      delivered: Boolean(emailResult.delivered),
      provider: emailResult.provider,
      previewOnly: Boolean(emailResult.previewOnly),
      ...(emailResult.error ? { error: emailResult.error } : {}),
      // Only expose verification token in non-production when local fallback is active for testing/demo
      ...(process.env.NODE_ENV !== 'production' && emailResult.previewOnly
        ? { devVerificationToken: rawVerificationToken }
        : {}),
    },
  };
}

export async function verifyEmailToken(rawToken, ipAddress = '') {
  const cleanToken = String(rawToken || '').trim();
  if (!cleanToken) {
    throw new AppError('Verification token is required.', 400, 'INVALID_VERIFICATION_TOKEN');
  }
  const tokenHash = hashToken(cleanToken);
  const user = await User.findOne({
    emailVerificationTokenHash: tokenHash,
    emailVerificationExpires: { $gt: new Date() },
  }).select('+emailVerificationTokenHash +emailVerificationExpires');

  if (!user) {
    throw new AppError(
      'Verification link is invalid or has expired.',
      400,
      'INVALID_VERIFICATION_TOKEN'
    );
  }

  user.isEmailVerified = true;
  if (user.accountStatus === 'pending_verification') {
    user.accountStatus = 'active';
  }
  user.emailVerificationTokenHash = undefined;
  user.emailVerificationExpires = undefined;
  await user.save();

  await recordActivity({
    actorId: user._id,
    actorRole: user.role,
    action: 'EMAIL_VERIFIED',
    entityType: 'Auth',
    entityId: user._id.toString(),
    ipAddress,
  });

  return user.toSafeJSON();
}

export async function resendVerification(email, ipAddress = '') {
  const emailStatus = getEmailConfigStatus();
  if (
    process.env.NODE_ENV === 'production' &&
    !emailStatus.configured &&
    process.env.DEMO_AUTO_VERIFY !== 'true'
  ) {
    return {
      queued: false,
      emailDelivery: {
        delivered: false,
        provider: emailStatus.provider,
        previewOnly: true,
        error: 'Email verification service is not configured on the server.',
      },
    };
  }

  const cleanEmail = String(email || '').trim().toLowerCase();
  const user = await User.findOne({ email: cleanEmail });
  // Safe response regardless of whether email exists
  if (!user || user.isEmailVerified || user.accountStatus === 'suspended') {
    return {
      queued: true,
      emailDelivery: {
        delivered: true,
        provider: emailStatus.provider,
      },
    };
  }

  const rawToken = generateOpaqueToken(32);
  user.emailVerificationTokenHash = hashToken(rawToken);
  user.emailVerificationExpires = new Date(Date.now() + VERIFICATION_TTL_MS);
  await user.save();

  const emailResult = await sendVerificationEmail({
    to: user.email,
    name: user.name,
    verificationToken: rawToken,
  });

  await recordActivity({
    actorId: user._id,
    actorRole: user.role,
    action: 'VERIFICATION_RESENT',
    entityType: 'Auth',
    entityId: user._id.toString(),
    metadata: { emailProvider: emailResult.provider, emailDelivered: Boolean(emailResult.delivered) },
    ipAddress,
  });

  return {
    queued: Boolean(emailResult.delivered),
    emailDelivery: {
      delivered: Boolean(emailResult.delivered),
      provider: emailResult.provider,
      previewOnly: Boolean(emailResult.previewOnly),
      ...(emailResult.error ? { error: emailResult.error } : {}),
      ...(process.env.NODE_ENV !== 'production' && emailResult.previewOnly
        ? { devVerificationToken: rawToken }
        : {}),
    },
  };
}

export async function loginUser({ email, password }, { ipAddress = '', userAgent = '' } = {}) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const user = await User.findOne({ email: cleanEmail }).select(
    '+passwordHash +failedLoginAttempts +lockUntil'
  );

  // Generic failure to prevent account enumeration
  if (!user) {
    throw new AppError('Invalid email or password.', 401, 'INVALID_CREDENTIALS');
  }

  if (user.lockUntil && user.lockUntil > new Date()) {
    throw new AppError(
      'Account temporarily locked due to multiple failed login attempts. Please try again later.',
      423,
      'ACCOUNT_LOCKED'
    );
  }

  const passwordValid = await bcrypt.compare(password, user.passwordHash);
  if (!passwordValid) {
    user.failedLoginAttempts = (user.failedLoginAttempts || 0) + 1;
    if (user.failedLoginAttempts >= MAX_FAILED_ATTEMPTS) {
      user.lockUntil = new Date(Date.now() + LOCKOUT_DURATION_MS);
      user.failedLoginAttempts = 0;
    }
    await user.save();

    await recordActivity({
      actorId: user._id,
      actorRole: user.role,
      action: 'LOGIN_FAILED',
      entityType: 'Auth',
      entityId: user._id.toString(),
      ipAddress,
    });

    throw new AppError('Invalid email or password.', 401, 'INVALID_CREDENTIALS');
  }

  if (user.accountStatus === 'suspended') {
    throw new AppError('This account has been suspended.', 403, 'ACCOUNT_SUSPENDED');
  }

  if (!user.isEmailVerified || user.accountStatus === 'pending_verification') {
    throw new AppError(
      'Please verify your email address before signing in.',
      403,
      'EMAIL_NOT_VERIFIED'
    );
  }

  user.failedLoginAttempts = 0;
  user.lockUntil = undefined;
  user.lastLoginAt = new Date();
  await user.save();

  const expiresIn = process.env.JWT_EXPIRES_IN || '1d';
  const ttlMs = parseDurationMs(expiresIn);
  const jti = uuidv4();

  await Session.create({
    jti,
    userId: user._id,
    revoked: false,
    userAgent: String(userAgent).slice(0, 250),
    ipAddress,
    expiresAt: new Date(Date.now() + ttlMs),
  });

  const jwtToken = signAuthJwt(
    { sub: user._id.toString(), role: user.role, jti },
    expiresIn
  );

  await recordActivity({
    actorId: user._id,
    actorRole: user.role,
    action: 'USER_LOGGED_IN',
    entityType: 'Auth',
    entityId: user._id.toString(),
    ipAddress,
  });

  return {
    user: user.toSafeJSON(),
    jwtToken,
    maxAgeMs: ttlMs,
  };
}

export async function logoutSession({ jti, userId, role }, ipAddress = '') {
  if (jti) {
    await Session.updateOne({ jti }, { $set: { revoked: true } });
  }
  if (userId) {
    await recordActivity({
      actorId: userId,
      actorRole: role || 'citizen',
      action: 'USER_LOGGED_OUT',
      entityType: 'Auth',
      entityId: String(userId),
      ipAddress,
    });
  }
}

export async function requestPasswordReset(email, ipAddress = '') {
  const user = await User.findOne({ email });
  // Safe non-enumerating response
  if (!user || user.accountStatus === 'suspended') {
    return { queued: true };
  }

  const rawResetToken = generateOpaqueToken(32);
  user.passwordResetTokenHash = hashToken(rawResetToken);
  user.passwordResetExpires = new Date(Date.now() + RESET_TTL_MS);
  await user.save();

  const emailResult = await sendPasswordResetEmail({
    to: user.email,
    name: user.name,
    resetToken: rawResetToken,
  });

  await recordActivity({
    actorId: user._id,
    actorRole: user.role,
    action: 'PASSWORD_RESET_REQUESTED',
    entityType: 'Auth',
    entityId: user._id.toString(),
    ipAddress,
  });

  return {
    queued: true,
    ...(process.env.NODE_ENV !== 'production' && emailResult.previewOnly
      ? { devResetToken: rawResetToken }
      : {}),
  };
}

export async function resetPassword({ token, password }, ipAddress = '') {
  const tokenHash = hashToken(token);
  const user = await User.findOne({
    passwordResetTokenHash: tokenHash,
    passwordResetExpires: { $gt: new Date() },
  }).select('+passwordResetTokenHash +passwordResetExpires +passwordHash');

  if (!user) {
    throw new AppError('Password reset token is invalid or has expired.', 400, 'INVALID_RESET_TOKEN');
  }

  user.passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  user.passwordResetTokenHash = undefined;
  user.passwordResetExpires = undefined;
  user.failedLoginAttempts = 0;
  user.lockUntil = undefined;
  await user.save();

  // Invalidate all existing sessions on password reset
  await Session.updateMany({ userId: user._id }, { $set: { revoked: true } });

  await recordActivity({
    actorId: user._id,
    actorRole: user.role,
    action: 'PASSWORD_RESET_COMPLETED',
    entityType: 'Auth',
    entityId: user._id.toString(),
    ipAddress,
  });

  return { reset: true };
}

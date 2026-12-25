import bcrypt from 'bcryptjs';
import { User } from '../models/User.js';
import { Session } from '../models/Session.js';
import { AppError, asyncHandler } from '../utils/AppError.js';
import { recordActivity } from '../utils/auditLogger.js';

export const getProfile = asyncHandler(async (req, res) => {
  res.status(200).json({
    success: true,
    data: { user: req.user.toSafeJSON() },
  });
});

export const updateProfile = asyncHandler(async (req, res) => {
  const updates = req.body;
  const user = req.user;

  // Never allow role escalation or accountStatus manipulation through profile update
  if (updates.name !== undefined) user.name = updates.name;
  if (updates.phone !== undefined) user.phone = updates.phone;
  if (updates.preferredLanguage !== undefined) user.preferredLanguage = updates.preferredLanguage;

  if (['volunteer', 'police', 'ambulance', 'rescue'].includes(user.role)) {
    if (updates.volunteerAvailability !== undefined) {
      user.volunteerAvailability = updates.volunteerAvailability;
    }
    if (updates.volunteerSkills !== undefined) {
      user.volunteerSkills = updates.volunteerSkills;
    }
    if (updates.trainingCertifications !== undefined) {
      user.trainingCertifications = updates.trainingCertifications;
    }
    if (updates.serviceArea !== undefined) {
      user.serviceArea = updates.serviceArea;
    }
    if (updates.department !== undefined) {
      user.department = updates.department;
    }
    if (updates.lastKnownCoordinates !== undefined) {
      user.lastKnownCoordinates = updates.lastKnownCoordinates;
      user.locationSharedAt = new Date();
    }
    user.lastCheckInAt = new Date();
  }

  await user.save();

  await recordActivity({
    actorId: user._id,
    actorRole: user.role,
    action: 'PROFILE_UPDATED',
    entityType: 'User',
    entityId: user._id.toString(),
    ipAddress: req.ip,
  });

  res.status(200).json({
    success: true,
    message: 'Profile updated successfully.',
    data: { user: user.toSafeJSON() },
  });
});

export const changePassword = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  const userWithHash = await User.findById(req.user._id).select('+passwordHash');

  if (!userWithHash) {
    throw new AppError('User not found.', 404, 'USER_NOT_FOUND');
  }

  const valid = await bcrypt.compare(currentPassword, userWithHash.passwordHash);
  if (!valid) {
    throw new AppError('Current password is incorrect.', 401, 'INVALID_CURRENT_PASSWORD');
  }

  userWithHash.passwordHash = await bcrypt.hash(newPassword, 12);
  await userWithHash.save();

  // Revoke all other active sessions for security while keeping the current session active
  const revokeResult = await Session.updateMany(
    { userId: userWithHash._id, jti: { $ne: req.auth.jti }, revoked: false },
    { $set: { revoked: true } }
  );

  await recordActivity({
    actorId: userWithHash._id,
    actorRole: userWithHash.role,
    action: 'PASSWORD_CHANGED',
    entityType: 'Auth',
    entityId: userWithHash._id.toString(),
    metadata: { revokedOtherSessions: revokeResult.modifiedCount || 0 },
    ipAddress: req.ip,
  });

  res.status(200).json({
    success: true,
    message: 'Password changed successfully. Other active sessions have been signed out.',
    data: { revokedOtherSessions: revokeResult.modifiedCount || 0 },
  });
});

export const listMySessions = asyncHandler(async (req, res) => {
  const sessions = await Session.find({
    userId: req.user._id,
    revoked: false,
    expiresAt: { $gt: new Date() },
  })
    .sort({ createdAt: -1 })
    .lean();

  res.status(200).json({
    success: true,
    data: {
      items: sessions.map((s) => ({
        id: s._id.toString(),
        isCurrent: s.jti === req.auth.jti,
        userAgent: s.userAgent || 'Unknown browser/device',
        ipAddress: s.ipAddress || '',
        createdAt: s.createdAt,
        expiresAt: s.expiresAt,
      })),
    },
  });
});

export const revokeOtherSessions = asyncHandler(async (req, res) => {
  const result = await Session.updateMany(
    { userId: req.user._id, jti: { $ne: req.auth.jti }, revoked: false },
    { $set: { revoked: true } }
  );

  await recordActivity({
    actorId: req.user._id,
    actorRole: req.user.role,
    action: 'OTHER_SESSIONS_REVOKED',
    entityType: 'Auth',
    entityId: req.user._id.toString(),
    metadata: { revokedCount: result.modifiedCount || 0 },
    ipAddress: req.ip,
  });

  res.status(200).json({
    success: true,
    message: 'All other active sessions have been signed out.',
    data: { revokedCount: result.modifiedCount || 0 },
  });
});

export const listUsersAdmin = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
  const filter = {};

  if (req.query.role && ['citizen', 'volunteer', 'admin'].includes(req.query.role)) {
    filter.role = req.query.role;
  }
  if (
    req.query.accountStatus &&
    ['pending_verification', 'active', 'suspended'].includes(req.query.accountStatus)
  ) {
    filter.accountStatus = req.query.accountStatus;
  }

  const [users, total] = await Promise.all([
    User.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    User.countDocuments(filter),
  ]);

  res.status(200).json({
    success: true,
    data: {
      items: users.map((u) => u.toSafeJSON()),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    },
  });
});

export const updateUserStatusAdmin = asyncHandler(async (req, res) => {
  const targetUser = await User.findById(req.params.id);
  if (!targetUser) {
    throw new AppError('User not found.', 404, 'USER_NOT_FOUND');
  }

  if (targetUser._id.toString() === req.user._id.toString()) {
    throw new AppError('You cannot suspend your own administrator account.', 400, 'INVALID_ACTION');
  }

  targetUser.accountStatus = req.body.accountStatus;
  await targetUser.save();

  await recordActivity({
    actorId: req.user._id,
    actorRole: req.user.role,
    action: 'USER_STATUS_UPDATED',
    entityType: 'User',
    entityId: targetUser._id.toString(),
    metadata: { accountStatus: targetUser.accountStatus },
    ipAddress: req.ip,
  });

  res.status(200).json({
    success: true,
    message: 'User account status updated.',
    data: { user: targetUser.toSafeJSON() },
  });
});

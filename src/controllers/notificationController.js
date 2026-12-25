import { Notification } from '../models/Notification.js';
import { EmergencyRequest } from '../models/EmergencyRequest.js';
import { AppError, asyncHandler } from '../utils/AppError.js';
import { recordActivity } from '../utils/auditLogger.js';

export const listMyNotifications = asyncHandler(async (req, res) => {
  const filter = { recipientId: req.user._id };
  if (req.query.deliveryStatus) {
    filter.deliveryStatus = req.query.deliveryStatus;
  }

  const items = await Notification.find(filter)
    .sort({ createdAt: -1 })
    .limit(40)
    .lean();

  res.status(200).json({
    success: true,
    data: { items },
  });
});

export const markNotificationDelivered = asyncHandler(async (req, res) => {
  const notif = await Notification.findOne({ notificationId: req.params.notificationId });
  if (!notif) {
    throw new AppError('Notification not found.', 404, 'NOTIFICATION_NOT_FOUND');
  }

  if (notif.recipientId.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
    throw new AppError('Forbidden.', 403, 'FORBIDDEN');
  }

  if (notif.deliveryStatus === 'queued' || notif.deliveryStatus === 'sent') {
    notif.deliveryStatus = 'delivered';
    notif.deliveredAt = new Date();
    await notif.save();
  }

  res.status(200).json({
    success: true,
    data: { notification: notif },
  });
});

export const acknowledgeNotification = asyncHandler(async (req, res) => {
  const notif = await Notification.findOne({ notificationId: req.params.notificationId });
  if (!notif) {
    throw new AppError('Notification not found.', 404, 'NOTIFICATION_NOT_FOUND');
  }

  if (notif.recipientId.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
    throw new AppError('Forbidden.', 403, 'FORBIDDEN');
  }

  const now = new Date();
  notif.deliveryStatus = 'acknowledged';
  if (!notif.deliveredAt) notif.deliveredAt = now;
  notif.acknowledgedAt = now;
  notif.acknowledgedBy = req.user._id;
  await notif.save();

  if (notif.requestRef) {
    await EmergencyRequest.updateOne(
      { _id: notif.requestRef },
      {
        $set: {
          ...(notif.incidentState === 'NOTIFIED' || !notif.incidentState ? {} : {}),
        },
        $push: {
          acknowledgementHistory: {
            actorId: req.user._id,
            actorName: req.user.name,
            actorRole: req.user.role,
            action: 'acknowledged',
            timestamp: now,
            notes: `Notification (${notif.notificationId.slice(0, 8)}) acknowledged by ${req.user.role}.`,
          },
        },
      }
    ).catch(() => {});

    await EmergencyRequest.updateOne(
      { _id: notif.requestRef, incidentState: { $in: ['NEW', 'PENDING', 'NOTIFIED'] } },
      { $set: { incidentState: 'ACKNOWLEDGED', deliveryState: 'RECEIVED_BY_RESPONDER' } }
    ).catch(() => {});
  }

  await recordActivity({
    actorId: req.user._id,
    actorRole: req.user.role,
    action: 'NOTIFICATION_ACKNOWLEDGED',
    entityType: 'Notification',
    entityId: notif.notificationId,
    metadata: { incidentId: notif.incidentId },
    ipAddress: req.ip,
  });

  res.status(200).json({
    success: true,
    message: 'Notification receipt acknowledged.',
    data: { notification: notif },
  });
});

export const listNotificationsAuditAdmin = asyncHandler(async (req, res) => {
  const filter = {};
  if (req.query.incidentId) filter.incidentId = req.query.incidentId;
  if (req.query.deliveryStatus) filter.deliveryStatus = req.query.deliveryStatus;

  const items = await Notification.find(filter)
    .populate('recipientId', 'name role department')
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();

  res.status(200).json({
    success: true,
    data: { items },
  });
});

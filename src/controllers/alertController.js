import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import { EmergencyAlert } from '../models/EmergencyAlert.js';
import { Resource } from '../models/Resource.js';
import { AppError, asyncHandler } from '../utils/AppError.js';
import { recordActivity } from '../utils/auditLogger.js';
import { publishAlertNotification } from '../aws/snsService.js';

export const createAlertSchema = z.object({
  title: z.string().trim().min(3).max(140),
  message: z.string().trim().min(5).max(1000),
  severity: z.enum(['advisory', 'warning', 'critical']).default('warning'),
  zone: z.string().trim().min(2).max(160),
  category: z.enum(['flood', 'weather', 'medical', 'shelter', 'general']).default('general'),
  expiresInHours: z.coerce.number().min(1).max(168).default(24),
});

export const listPublicAlerts = asyncHandler(async (req, res) => {
  const now = new Date();
  const filter = {
    isActive: true,
    expiresAt: { $gt: now },
  };

  if (req.query.zone) {
    const escaped = String(req.query.zone).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.zone = { $regex: escaped, $options: 'i' };
  }

  const [alerts, nearbyShelters, alertHistory] = await Promise.all([
    EmergencyAlert.find(filter)
      .populate('publishedBy', 'name role')
      .sort({ severity: 1, createdAt: -1 })
      .limit(30)
      .lean(),
    Resource.find({
      verificationStatus: 'approved',
      availabilityStatus: { $in: ['available', 'limited'] },
      category: { $in: ['shelter', 'medical', 'water', 'food'] },
    })
      .sort({ updatedAt: -1 })
      .limit(15)
      .lean(),
    EmergencyAlert.find({})
      .select('alertId title severity zone isActive expiresAt createdAt')
      .sort({ createdAt: -1 })
      .limit(20)
      .lean(),
  ]);

  res.status(200).json({
    success: true,
    data: {
      alerts,
      nearbyResourcesAndShelters: nearbyShelters,
      history: alertHistory,
      lastUpdatedAt: now.toISOString(),
    },
  });
});

export const createAlertAdmin = asyncHandler(async (req, res) => {
  const { title, message, severity, zone, category, expiresInHours } = req.body;
  const expiresAt = new Date(Date.now() + expiresInHours * 60 * 60 * 1000);

  const snsDelivery = await publishAlertNotification({ title, message, severity, zone });

  const alert = await EmergencyAlert.create({
    alertId: uuidv4(),
    title,
    message,
    severity,
    zone,
    category,
    publishedBy: req.user._id,
    expiresAt,
    isActive: true,
    snsDelivery,
  });

  await recordActivity({
    actorId: req.user._id,
    actorRole: req.user.role,
    action: 'EMERGENCY_ALERT_PUBLISHED',
    entityType: 'System',
    entityId: alert.alertId,
    metadata: { severity, zone, snsProvider: snsDelivery.provider },
    ipAddress: req.ip,
  });

  res.status(201).json({
    success: true,
    message: 'Official emergency alert published.',
    data: { alert },
  });
});

export const deactivateAlertAdmin = asyncHandler(async (req, res) => {
  const alert = await EmergencyAlert.findOne({ alertId: req.params.alertId });
  if (!alert) {
    throw new AppError('Emergency alert not found.', 404, 'ALERT_NOT_FOUND');
  }
  alert.isActive = false;
  await alert.save();

  await recordActivity({
    actorId: req.user._id,
    actorRole: req.user.role,
    action: 'EMERGENCY_ALERT_DEACTIVATED',
    entityType: 'System',
    entityId: alert.alertId,
    ipAddress: req.ip,
  });

  res.status(200).json({
    success: true,
    message: 'Emergency alert deactivated.',
    data: { alert },
  });
});

import { EmergencyRequest } from '../models/EmergencyRequest.js';
import { RelayMessage } from '../models/RelayMessage.js';
import { Notification } from '../models/Notification.js';
import { asyncHandler } from '../utils/AppError.js';
import { validateRelayEnvelope } from '../services/relayValidationService.js';
import { syncOfflineBatch } from '../services/syncService.js';

export const validateRelayHandler = asyncHandler(async (req, res) => {
  const validated = validateRelayEnvelope(req.body.payload);
  const existing = await EmergencyRequest.findOne({ requestId: validated.id })
    .select('requestId status incidentState deliveryState syncStatus createdAt')
    .lean();

  res.status(200).json({
    success: true,
    data: {
      valid: true,
      payload: validated,
      alreadySyncedOnServer: Boolean(existing),
      serverRecord: existing || null,
    },
  });
});

export const ingestGatewayRelayHandler = asyncHandler(async (req, res) => {
  const validated = validateRelayEnvelope(req.body.payload);
  const results = await syncOfflineBatch(
    [
      {
        requestId: validated.id,
        citizenIdentifier: validated.cit || '',
        category: validated.cat,
        description: validated.desc,
        approximateLocation: validated.loc,
        coordinates: validated.coords,
        priority: validated.prio,
        offlineCreatedAt: validated.ts,
        expiresAt: validated.expiresAt || validated.exp,
        payloadVersion: validated.v || 2,
        source: req.body.source || 'shelter_gateway',
        channel: validated.channel || 'shelter_gateway',
        hops: validated.hops || [],
        checksum: validated.checksum,
      },
    ],
    req.user,
    req.ip
  );

  res.status(200).json({
    success: true,
    message: 'Shelter gateway relay envelope processed.',
    data: { result: results[0] },
  });
});

export const syncBatchHandler = asyncHandler(async (req, res) => {
  const results = await syncOfflineBatch(req.body.items, req.user, req.ip);

  const summary = {
    total: results.length,
    synced: results.filter((r) => r.status === 'synced').length,
    duplicate: results.filter((r) => r.status === 'duplicate').length,
    conflict: results.filter((r) => r.status === 'conflict').length,
    failed: results.filter((r) => r.status === 'failed').length,
  };

  res.status(200).json({
    success: true,
    message: 'Offline synchronization batch processed.',
    data: { summary, results },
  });
});

export const getSyncMonitorAdmin = asyncHandler(async (req, res) => {
  const [recentOfflineRequests, totalOfflineCount, syncedCount, relayMessagesCount, notificationStats] =
    await Promise.all([
      EmergencyRequest.find({ offlineOrigin: true })
        .populate('syncedBy', 'name role')
        .populate('createdBy', 'name role')
        .sort({ syncedAt: -1, createdAt: -1 })
        .limit(50)
        .lean(),
      EmergencyRequest.countDocuments({ offlineOrigin: true }),
      EmergencyRequest.countDocuments({ offlineOrigin: true, syncStatus: 'synced' }),
      RelayMessage.countDocuments({}),
      Notification.aggregate([{ $group: { _id: '$deliveryStatus', count: { $sum: 1 } } }]),
    ]);

  const notifBreakdown = notificationStats.reduce((acc, row) => {
    acc[row._id] = row.count;
    return acc;
  }, {});

  res.status(200).json({
    success: true,
    data: {
      stats: {
        totalOfflineOrigin: totalOfflineCount,
        synced: syncedCount,
        relayMessagesLogged: relayMessagesCount,
        notificationDelivery: notifBreakdown,
      },
      items: recentOfflineRequests,
    },
  });
});

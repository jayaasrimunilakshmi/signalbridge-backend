import { EmergencyRequest } from '../models/EmergencyRequest.js';
import { asyncHandler } from '../utils/AppError.js';
import { validateQrPayload } from '../services/qrValidationService.js';
import { syncOfflineBatch } from '../services/syncService.js';

export const validateQrHandler = asyncHandler(async (req, res) => {
  const validated = validateQrPayload(req.body.payload);
  const existing = await EmergencyRequest.findOne({ requestId: validated.id })
    .select('requestId status syncStatus createdAt')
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
  const [recentOfflineRequests, totalOfflineCount, syncedCount] = await Promise.all([
    EmergencyRequest.find({ offlineOrigin: true })
      .populate('syncedBy', 'name role')
      .populate('createdBy', 'name role')
      .sort({ syncedAt: -1, createdAt: -1 })
      .limit(50)
      .lean(),
    EmergencyRequest.countDocuments({ offlineOrigin: true }),
    EmergencyRequest.countDocuments({ offlineOrigin: true, syncStatus: 'synced' }),
  ]);

  res.status(200).json({
    success: true,
    data: {
      stats: {
        totalOfflineOrigin: totalOfflineCount,
        synced: syncedCount,
      },
      items: recentOfflineRequests,
    },
  });
});

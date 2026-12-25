import { EmergencyRequest } from '../models/EmergencyRequest.js';
import { recordActivity } from '../utils/auditLogger.js';
import { analyzeEmergencyRequest } from './aiService.js';
import { computeQrChecksum } from './qrValidationService.js';

function normalizeRelayHistory(hops = []) {
  return hops.map((hop, idx) => ({
    deviceAlias: String(hop.d).slice(0, 40),
    relayedAt: new Date(hop.t),
    hopNumber: idx + 1,
  }));
}

/**
 * Synchronizes offline-created and multi-hop QR-relayed requests idempotently.
 * Imported QR requests never bypass coordinator verification.
 */
export async function syncOfflineBatch(items, actorUser, ipAddress = '') {
  const results = [];

  for (const item of items) {
    try {
      const hops = Array.isArray(item.hops) ? item.hops : [];
      if (item.checksum) {
        const expected = computeQrChecksum({
          v: item.qrPayloadVersion || 1,
          id: item.requestId,
          cat: item.category,
          loc: item.approximateLocation,
          ts: item.offlineCreatedAt,
          hops,
        });
        if (item.checksum !== expected) {
          results.push({
            requestId: item.requestId,
            status: 'failed',
            reason: 'Checksum mismatch on offline payload.',
          });
          continue;
        }
      }

      const existing = await EmergencyRequest.findOne({ requestId: item.requestId });

      if (existing) {
        const contentDiffers =
          existing.description.trim() !== item.description.trim() ||
          existing.category !== item.category ||
          existing.approximateLocation.trim() !== item.approximateLocation.trim();

        if (contentDiffers && existing.status !== 'pending') {
          results.push({
            requestId: item.requestId,
            status: 'conflict',
            serverStatus: existing.status,
            reason: 'Request already exists and has progressed on the server.',
          });
          continue;
        }

        // Merge additional relay hop history if an unverified pending request arrives via a longer relay path
        if (existing.status === 'pending' && hops.length > (existing.relayHistory?.length || 0)) {
          existing.relayHistory = normalizeRelayHistory(hops);
          existing.hopCount = Math.max(existing.hopCount || 0, Math.max(0, hops.length - 1));
          await existing.save();
        }

        results.push({
          requestId: item.requestId,
          status: 'duplicate',
          serverStatus: existing.status,
          syncedAt: existing.syncedAt || existing.createdAt,
          hopCount: existing.hopCount || 0,
        });
        continue;
      }

      const aiSuggestion = await analyzeEmergencyRequest({
        requestId: item.requestId,
        category: item.category,
        description: item.description,
        approximateLocation: item.approximateLocation,
      });

      const relayHistory = normalizeRelayHistory(hops);
      const hopCount = Math.max(0, relayHistory.length - 1);

      const created = await EmergencyRequest.create({
        requestId: item.requestId,
        createdBy: item.source === 'local_offline' ? actorUser._id : undefined,
        syncedBy: actorUser._id,
        category: item.category,
        description: item.description,
        approximateLocation: item.approximateLocation,
        coordinates: item.coordinates,
        offlineOrigin: true,
        syncStatus: 'synced',
        offlineCreatedAt: new Date(item.offlineCreatedAt),
        syncedAt: new Date(),
        qrPayloadVersion: item.qrPayloadVersion || 1,
        relayHistory,
        hopCount,
        trustLevel: item.source === 'qr_import' ? 'unverified_qr_relay' : 'authenticated_user',
        urgencySuggestion: aiSuggestion,
        verifiedUrgency: 'unreviewed',
        status: 'pending',
      });

      await recordActivity({
        actorId: actorUser._id,
        actorRole: actorUser.role,
        action: 'OFFLINE_REQUEST_SYNCED',
        entityType: 'Sync',
        entityId: created.requestId,
        metadata: { source: item.source, hopCount, trustLevel: created.trustLevel },
        ipAddress,
      });

      results.push({
        requestId: created.requestId,
        status: 'synced',
        serverStatus: created.status,
        syncedAt: created.syncedAt,
        hopCount: created.hopCount,
      });
    } catch (err) {
      results.push({
        requestId: item.requestId,
        status: 'failed',
        reason: err.message || 'Synchronization failed.',
      });
    }
  }

  return results;
}

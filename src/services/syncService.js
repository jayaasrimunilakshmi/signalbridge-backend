import { v4 as uuidv4 } from 'uuid';
import { EmergencyRequest } from '../models/EmergencyRequest.js';
import { RelayMessage } from '../models/RelayMessage.js';
import { recordActivity } from '../utils/auditLogger.js';
import { analyzeEmergencyRequest } from './aiService.js';
import { computeRelayChecksum } from './relayValidationService.js';
import { dispatchMultiResponderNotifications } from './dispatchEngine.js';

function normalizeRelayHistory(hops = [], defaultChannel = 'local_offline') {
  return hops.map((hop, idx) => ({
    deviceAlias: String(hop.d).slice(0, 60),
    channel: hop.ch || defaultChannel,
    relayedAt: new Date(hop.t),
    hopNumber: idx + 1,
    acknowledgedByDevice: true,
  }));
}

/**
 * Synchronizes offline-created and store-and-forward device-relayed requests idempotently.
 * Handles deduplication, expiry validation, checksum verification, RelayMessage logging,
 * and immediate multi-responder dispatch once cloud sync succeeds.
 */
export async function syncOfflineBatch(items, actorUser, ipAddress = '') {
  const results = [];

  for (const item of items) {
    try {
      const hops = Array.isArray(item.hops) ? item.hops : [];
      if (item.expiresAt && new Date(item.expiresAt).getTime() < Date.now()) {
        results.push({
          requestId: item.requestId,
          status: 'failed',
          reason: 'Offline relay item expired before synchronization.',
        });
        continue;
      }

      if (item.checksum) {
        const expected = computeRelayChecksum({
          v: item.payloadVersion || 2,
          incidentId: item.requestId,
          category: item.category,
          approximateLocation: item.approximateLocation,
          timestamp: item.offlineCreatedAt,
          hops,
        });
        if (item.checksum !== expected) {
          results.push({
            requestId: item.requestId,
            status: 'failed',
            reason: 'Checksum mismatch on offline relay payload.',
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
            incidentState: existing.incidentState,
            reason: 'Request already exists and has progressed on the server.',
          });
          continue;
        }

        // Merge additional relay hop metadata if pending item arrives along another carrier path
        if (existing.status === 'pending' && hops.length > (existing.relayHistory?.length || 0)) {
          existing.relayHistory = normalizeRelayHistory(hops, item.channel || 'ble_gatt');
          existing.hopCount = Math.max(existing.hopCount || 0, Math.max(0, hops.length - 1));
          await existing.save();
        }

        results.push({
          requestId: item.requestId,
          status: 'duplicate',
          serverStatus: existing.status,
          incidentState: existing.incidentState,
          deliveryState: existing.deliveryState,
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

      const relayHistory = normalizeRelayHistory(hops, item.channel || 'local_offline');
      const hopCount = Math.max(0, relayHistory.length - 1);
      const isPeerRelayed = item.source === 'device_relay';
      const isShelterRelayed = item.source === 'shelter_gateway';
      const trustLevel = isShelterRelayed
        ? 'shelter_gateway_relay'
        : isPeerRelayed
        ? 'unverified_device_relay'
        : 'authenticated_user';
      const priority = item.priority || aiSuggestion?.level || 'medium';
      const now = new Date();

      const created = await EmergencyRequest.create({
        requestId: item.requestId,
        incidentId: item.requestId,
        citizenIdentifier: item.citizenIdentifier || actorUser._id.toString(),
        createdBy: item.source === 'local_offline' ? actorUser._id : undefined,
        syncedBy: actorUser._id,
        category: item.category,
        description: item.description,
        approximateLocation: item.approximateLocation,
        coordinates: item.coordinates,
        priority,
        offlineOrigin: true,
        syncStatus: 'synced',
        deliveryState: 'SYNCED_TO_SERVER',
        offlineCreatedAt: new Date(item.offlineCreatedAt),
        syncedAt: now,
        expiresAt: item.expiresAt ? new Date(item.expiresAt) : undefined,
        payloadVersion: item.payloadVersion || 2,
        relayHistory,
        hopCount,
        trustLevel,
        urgencySuggestion: aiSuggestion,
        verifiedUrgency: 'unreviewed',
        status: 'pending',
        incidentState: isPeerRelayed ? 'UNVERIFIED' : 'PENDING',
      });

      await RelayMessage.create({
        messageId: uuidv4(),
        incidentId: created.requestId,
        payloadHash: item.checksum || 'unhashed',
        originDeviceId: relayHistory[0]?.deviceAlias || 'unknown',
        targetGatewayId: actorUser._id.toString(),
        channel: item.channel || 'local_offline',
        hopHistory: relayHistory,
        status: 'synced',
        expiresAt: item.expiresAt ? new Date(item.expiresAt) : undefined,
      }).catch(() => {});

      await dispatchMultiResponderNotifications(created, actorUser, { ipAddress }).catch(() => {});

      await recordActivity({
        actorId: actorUser._id,
        actorRole: actorUser.role,
        action: 'OFFLINE_REQUEST_SYNCED',
        entityType: 'Sync',
        entityId: created.requestId,
        metadata: { source: item.source, channel: item.channel, hopCount, trustLevel: created.trustLevel },
        ipAddress,
      });

      results.push({
        requestId: created.requestId,
        status: 'synced',
        serverStatus: created.status,
        incidentState: created.incidentState,
        deliveryState: created.deliveryState,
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

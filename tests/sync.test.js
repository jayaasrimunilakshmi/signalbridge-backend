import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { v4 as uuidv4 } from 'uuid';
import { clearTestDb, createAuthenticatedAgent, setupTestDb, teardownTestDb } from './testHelpers.js';
import { computeRelayChecksum } from '../src/services/relayValidationService.js';
import { EmergencyRequest } from '../src/models/EmergencyRequest.js';
import { RelayMessage } from '../src/models/RelayMessage.js';

let app;

before(async () => {
  app = await setupTestDb();
});

beforeEach(async () => {
  await clearTestDb();
});

after(async () => {
  await teardownTestDb();
});

describe('Offline D2D Relay Validation & Cloud Synchronization', () => {
  it('rejects device relay payloads containing forbidden sensitive fields or expired TTL', async () => {
    const volunteer = await createAuthenticatedAgent(app, {
      role: 'volunteer',
      email: 'relayvol@example.com',
      verifiedVolunteer: true,
    });

    const badPayload = {
      v: 2,
      id: uuidv4(),
      cat: 'water',
      desc: 'Need water packs',
      loc: 'Ward 3',
      ts: new Date().toISOString(),
      channel: 'ble_gatt',
      password: 'should-never-be-in-relay',
    };

    const res = await volunteer.agent
      .post('/api/relay/validate')
      .set('X-CSRF-Token', volunteer.csrfToken)
      .send({ payload: badPayload });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'RELAY_PRIVACY_VIOLATION');

    const expiredPayload = {
      v: 2,
      id: uuidv4(),
      cat: 'water',
      desc: 'Expired flood relay message',
      loc: 'Ward 3',
      ts: new Date(Date.now() - 86400000).toISOString(),
      expiresAt: new Date(Date.now() - 60000).toISOString(),
      channel: 'ble_gatt',
    };
    const expiredRes = await volunteer.agent
      .post('/api/relay/validate')
      .set('X-CSRF-Token', volunteer.csrfToken)
      .send({ payload: expiredPayload });
    assert.equal(expiredRes.status, 410);
    assert.equal(expiredRes.body.code, 'RELAY_EXPIRED');
  });

  it('synchronizes valid offline relay batches, prevents duplicates, and detects conflicts', async () => {
    const volunteer = await createAuthenticatedAgent(app, {
      role: 'volunteer',
      email: 'syncvol@example.com',
      verifiedVolunteer: true,
    });

    const requestId = uuidv4();
    const ts = new Date().toISOString();
    const hops = [{ d: 'SB-DEV01', t: ts, ch: 'ble_gatt' }];
    const checksum = computeRelayChecksum({
      v: 2,
      incidentId: requestId,
      category: 'food',
      approximateLocation: 'East School Shelter',
      timestamp: ts,
      hops,
    });

    const batchItem = {
      requestId,
      category: 'food',
      description: '20 people need dry food rations at shelter.',
      approximateLocation: 'East School Shelter',
      offlineCreatedAt: ts,
      payloadVersion: 2,
      source: 'device_relay',
      channel: 'ble_gatt',
      hops,
      checksum,
    };

    // First sync succeeds
    const sync1 = await volunteer.agent
      .post('/api/sync/batch')
      .set('X-CSRF-Token', volunteer.csrfToken)
      .send({ items: [batchItem] });
    assert.equal(sync1.status, 200);
    assert.equal(sync1.body.data.summary.synced, 1);

    const loggedRelay = await RelayMessage.findOne({ incidentId: requestId }).lean();
    assert.equal(loggedRelay.channel, 'ble_gatt');
    assert.equal(loggedRelay.status, 'synced');

    // Duplicate sync detected cleanly
    const sync2 = await volunteer.agent
      .post('/api/sync/batch')
      .set('X-CSRF-Token', volunteer.csrfToken)
      .send({ items: [batchItem] });
    assert.equal(sync2.status, 200);
    assert.equal(sync2.body.data.summary.duplicate, 1);

    // Simulate server progression -> conflict on altered offline payload
    await EmergencyRequest.updateOne({ requestId }, { $set: { status: 'assigned' } });
    const syncConflict = await volunteer.agent
      .post('/api/sync/batch')
      .set('X-CSRF-Token', volunteer.csrfToken)
      .send({
        items: [
          {
            ...batchItem,
            description: 'Edited offline description after assignment',
          },
        ],
      });
    assert.equal(syncConflict.status, 200);
    assert.equal(syncConflict.body.data.summary.conflict, 1);

    // Tampered checksum fails safely
    const syncBadChecksum = await volunteer.agent
      .post('/api/sync/batch')
      .set('X-CSRF-Token', volunteer.csrfToken)
      .send({
        items: [
          {
            requestId: uuidv4(),
            category: 'water',
            description: 'Tampered payload',
            approximateLocation: 'Zone 1',
            offlineCreatedAt: ts,
            checksum: 'deadbeef12345678',
          },
        ],
      });
    assert.equal(syncBadChecksum.status, 200);
    assert.equal(syncBadChecksum.body.data.summary.failed, 1);
  });

  it('validates and syncs multi-hop BLE/Wi-Fi Direct relay payloads while requiring coordinator verification', async () => {
    const volunteer = await createAuthenticatedAgent(app, {
      role: 'volunteer',
      email: 'multihop@example.com',
      verifiedVolunteer: true,
    });

    const requestId = uuidv4();
    const ts = new Date().toISOString();
    const hops = [
      { d: 'SB-DEVA01', t: ts, ch: 'ble_gatt' },
      { d: 'SB-DEVB02', t: new Date(Date.now() + 60000).toISOString(), ch: 'wifi_direct' },
      { d: 'SB-DEVC03', t: new Date(Date.now() + 120000).toISOString(), ch: 'shelter_gateway' },
    ];
    const checksum = computeRelayChecksum({
      v: 2,
      incidentId: requestId,
      category: 'medical',
      approximateLocation: 'Riverbank Ward 12',
      timestamp: ts,
      hops,
    });

    const relayRes = await volunteer.agent
      .post('/api/relay/validate')
      .set('X-CSRF-Token', volunteer.csrfToken)
      .send({
        payload: {
          v: 2,
          id: requestId,
          cat: 'medical',
          desc: 'Need insulin and bandages after road cut-off.',
          loc: 'Riverbank Ward 12',
          ts,
          channel: 'wifi_direct',
          hops,
          checksum,
        },
      });
    assert.equal(relayRes.status, 200);
    assert.equal(relayRes.body.data.payload.requiresCoordinatorVerification, true);

    const syncRes = await volunteer.agent
      .post('/api/sync/batch')
      .set('X-CSRF-Token', volunteer.csrfToken)
      .send({
        items: [
          {
            requestId,
            category: 'medical',
            description: 'Need insulin and bandages after road cut-off.',
            approximateLocation: 'Riverbank Ward 12',
            offlineCreatedAt: ts,
            payloadVersion: 2,
            source: 'device_relay',
            channel: 'shelter_gateway',
            hops,
            checksum,
          },
        ],
      });
    assert.equal(syncRes.status, 200);
    assert.equal(syncRes.body.data.summary.synced, 1);
    assert.equal(syncRes.body.data.results[0].hopCount, 2);
    assert.equal(syncRes.body.data.results[0].deliveryState, 'SYNCED_TO_SERVER');

    const stored = await EmergencyRequest.findOne({ requestId }).lean();
    assert.equal(stored.status, 'pending');
    assert.equal(stored.incidentState, 'UNVERIFIED');
    assert.equal(stored.trustLevel, 'unverified_device_relay');
    assert.equal(stored.relayHistory.length, 3);
  });
});

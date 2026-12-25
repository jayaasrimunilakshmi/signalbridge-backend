import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { v4 as uuidv4 } from 'uuid';
import { clearTestDb, createAuthenticatedAgent, setupTestDb, teardownTestDb } from './testHelpers.js';
import { computeQrChecksum } from '../src/services/qrValidationService.js';
import { EmergencyRequest } from '../src/models/EmergencyRequest.js';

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

describe('Offline QR Validation & Cloud Synchronization', () => {
  it('rejects QR payloads containing forbidden sensitive fields', async () => {
    const volunteer = await createAuthenticatedAgent(app, {
      role: 'volunteer',
      email: 'qrvol@example.com',
      verifiedVolunteer: true,
    });

    const badPayload = {
      v: 1,
      id: uuidv4(),
      cat: 'water',
      desc: 'Need water packs',
      loc: 'Ward 3',
      ts: new Date().toISOString(),
      origin: 'offline_qr',
      password: 'should-never-be-in-qr',
    };

    const res = await volunteer.agent
      .post('/api/qr/validate')
      .set('X-CSRF-Token', volunteer.csrfToken)
      .send({ payload: badPayload });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'QR_PRIVACY_VIOLATION');
  });

  it('synchronizes valid offline QR batches, prevents duplicates, and detects conflicts', async () => {
    const volunteer = await createAuthenticatedAgent(app, {
      role: 'volunteer',
      email: 'syncvol@example.com',
      verifiedVolunteer: true,
    });

    const requestId = uuidv4();
    const ts = new Date().toISOString();
    const checksum = computeQrChecksum({
      v: 1,
      id: requestId,
      cat: 'food',
      loc: 'East School Shelter',
      ts,
    });

    const batchItem = {
      requestId,
      category: 'food',
      description: '20 people need dry food rations at shelter.',
      approximateLocation: 'East School Shelter',
      offlineCreatedAt: ts,
      qrPayloadVersion: 1,
      source: 'qr_import',
      checksum,
    };

    // First sync succeeds
    const sync1 = await volunteer.agent
      .post('/api/sync/batch')
      .set('X-CSRF-Token', volunteer.csrfToken)
      .send({ items: [batchItem] });
    assert.equal(sync1.status, 200);
    assert.equal(sync1.body.data.summary.synced, 1);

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

  it('validates and syncs multi-hop v2 QR relay payloads while requiring coordinator verification', async () => {
    const volunteer = await createAuthenticatedAgent(app, {
      role: 'volunteer',
      email: 'multihop@example.com',
      verifiedVolunteer: true,
    });

    const requestId = uuidv4();
    const ts = new Date().toISOString();
    const hops = [
      { d: 'SB-DEVA01', t: ts },
      { d: 'SB-DEVB02', t: new Date(Date.now() + 60000).toISOString() },
      { d: 'SB-DEVC03', t: new Date(Date.now() + 120000).toISOString() },
    ];
    const checksum = computeQrChecksum({
      v: 2,
      id: requestId,
      cat: 'medical',
      loc: 'Riverbank Ward 12',
      ts,
      hops,
    });

    const qrRes = await volunteer.agent
      .post('/api/qr/validate')
      .set('X-CSRF-Token', volunteer.csrfToken)
      .send({
        payload: {
          v: 2,
          id: requestId,
          cat: 'medical',
          desc: 'Need insulin and bandages after road cut-off.',
          loc: 'Riverbank Ward 12',
          ts,
          origin: 'offline_qr',
          hops,
          checksum,
        },
      });
    assert.equal(qrRes.status, 200);
    assert.equal(qrRes.body.data.payload.requiresCoordinatorVerification, true);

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
            qrPayloadVersion: 2,
            source: 'qr_import',
            hops,
            checksum,
          },
        ],
      });
    assert.equal(syncRes.status, 200);
    assert.equal(syncRes.body.data.summary.synced, 1);
    assert.equal(syncRes.body.data.results[0].hopCount, 2);

    const stored = await EmergencyRequest.findOne({ requestId }).lean();
    assert.equal(stored.status, 'pending');
    assert.equal(stored.verifiedUrgency, 'unreviewed');
    assert.equal(stored.trustLevel, 'unverified_qr_relay');
    assert.equal(stored.relayHistory.length, 3);
  });
});

import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clearTestDb, createAuthenticatedAgent, setupTestDb, teardownTestDb } from './testHelpers.js';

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

describe('Role-Based Authorization', () => {
  it('blocks citizen from admin endpoints and unverified volunteer from resource registration', async () => {
    const citizen = await createAuthenticatedAgent(app, {
      role: 'citizen',
      email: 'cit1@example.com',
    });
    const unverifiedVol = await createAuthenticatedAgent(app, {
      role: 'volunteer',
      email: 'vol1@example.com',
      verifiedVolunteer: false,
    });
    const admin = await createAuthenticatedAgent(app, {
      role: 'admin',
      email: 'admin1@example.com',
    });

    // Citizen cannot access admin analytics or user list
    const adminCheck = await citizen.agent.get('/api/analytics/admin');
    assert.equal(adminCheck.status, 403);

    const userListCheck = await citizen.agent.get('/api/admin/users');
    assert.equal(userListCheck.status, 403);

    // Unverified volunteer cannot register resources
    const unverifiedResPost = await unverifiedVol.agent
      .post('/api/resources')
      .set('X-CSRF-Token', unverifiedVol.csrfToken)
      .send({
        category: 'food',
        title: 'Rice Packs',
        quantity: 25,
        unit: 'packs',
        approximateLocation: 'Ward 2',
      });
    assert.equal(unverifiedResPost.status, 403);
    assert.equal(unverifiedResPost.body.code, 'VOLUNTEER_NOT_VERIFIED');

    // Admin verifies volunteer
    const verifyVolRes = await admin.agent
      .patch(`/api/volunteers/${unverifiedVol.user.id}/verify`)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({ volunteerStatus: 'verified' });
    assert.equal(verifyVolRes.status, 200);

    // Now verified volunteer can submit resource (starts pending until admin approves)
    const verifiedResPost = await unverifiedVol.agent
      .post('/api/resources')
      .set('X-CSRF-Token', unverifiedVol.csrfToken)
      .send({
        category: 'food',
        title: 'Rice Packs',
        quantity: 25,
        unit: 'packs',
        approximateLocation: 'Ward 2',
      });
    assert.equal(verifiedResPost.status, 201);
    assert.equal(verifiedResPost.body.data.resource.verificationStatus, 'pending');
  });

  it('prevents one citizen from reading or cancelling another citizen request', async () => {
    const citA = await createAuthenticatedAgent(app, { role: 'citizen', email: 'cita@example.com' });
    const citB = await createAuthenticatedAgent(app, { role: 'citizen', email: 'citb@example.com' });

    const created = await citA.agent
      .post('/api/requests')
      .set('X-CSRF-Token', citA.csrfToken)
      .send({
        category: 'medical',
        description: 'Need insulin vials for elderly resident.',
        approximateLocation: 'Block C, Ward 9',
      });
    assert.equal(created.status, 201);
    const reqId = created.body.data.request.requestId;

    const readByB = await citB.agent.get(`/api/requests/${reqId}`);
    assert.equal(readByB.status, 403);

    const cancelByB = await citB.agent
      .post(`/api/requests/${reqId}/cancel`)
      .set('X-CSRF-Token', citB.csrfToken);
    assert.equal(cancelByB.status, 403);
  });
});

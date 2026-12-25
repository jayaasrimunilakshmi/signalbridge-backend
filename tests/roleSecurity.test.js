import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import {
  clearTestDb,
  createAuthenticatedAgent,
  setupTestDb,
  teardownTestDb,
} from './testHelpers.js';
import { ActivityLog } from '../src/models/ActivityLog.js';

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

describe('Phase 6 — 15 Role-Based Security & Dashboard Connection Tests', () => {
  it('TEST 1: Citizen registers -> logs in -> Citizen dashboard API loads real user data', async () => {
    const citizen = await createAuthenticatedAgent(app, {
      role: 'citizen',
      email: 't1-cit@example.com',
      name: 'Citizen One',
    });
    assert.equal(citizen.user.role, 'citizen');

    const dash = await citizen.agent.get('/api/requests/citizen-summary');
    assert.equal(dash.status, 200);
    assert.equal(dash.body.data.totals.totalRequests, 0);
  });

  it('TEST 2: Volunteer registers -> logs in -> Volunteer dashboard API loads with pending verification', async () => {
    const vol = await createAuthenticatedAgent(app, {
      role: 'volunteer',
      email: 't2-vol@example.com',
      name: 'Volunteer One',
      verifiedVolunteer: false,
    });
    assert.equal(vol.user.role, 'volunteer');
    assert.equal(vol.user.volunteerStatus, 'pending');

    const dash = await vol.agent.get('/api/volunteers/dashboard');
    assert.equal(dash.status, 200);
    assert.equal(dash.body.data.totals.totalAssignedTasks, 0);
  });

  it('TEST 3: Admin logs in -> Admin dashboard API loads real coordinator metrics', async () => {
    const admin = await createAuthenticatedAgent(app, {
      role: 'admin',
      email: 't3-admin@example.com',
      name: 'Admin Coordinator',
    });
    assert.equal(admin.user.role, 'admin');

    const dash = await admin.agent.get('/api/analytics/admin');
    assert.equal(dash.status, 200);
    assert.equal(typeof dash.body.data.totals.totalRequests, 'number');
    assert.ok(Array.isArray(dash.body.data.emergencyActivitySeries));
  });

  it('TEST 4 & TEST 5: Citizen attempting /api/analytics/admin or volunteer management API is denied (403)', async () => {
    const citizen = await createAuthenticatedAgent(app, {
      role: 'citizen',
      email: 't4-cit@example.com',
    });

    const adminDash = await citizen.agent.get('/api/analytics/admin');
    assert.equal(adminDash.status, 403);

    const volList = await citizen.agent.get('/api/volunteers');
    assert.equal(volList.status, 403);

    const volVerify = await citizen.agent
      .patch('/api/volunteers/507f1f77bcf86cd799439011/verify')
      .set('X-CSRF-Token', citizen.csrfToken)
      .send({ volunteerStatus: 'verified' });
    assert.equal(volVerify.status, 403);

    const citizenCannotHitVolDash = await citizen.agent.get('/api/volunteers/dashboard');
    assert.equal(citizenCannotHitVolDash.status, 403);
  });

  it('TEST 6 & TEST 7: Volunteer denied admin APIs and cannot modify another volunteer resource or assignment', async () => {
    const volA = await createAuthenticatedAgent(app, {
      role: 'volunteer',
      email: 't6-vola@example.com',
      verifiedVolunteer: true,
    });
    const volB = await createAuthenticatedAgent(app, {
      role: 'volunteer',
      email: 't6-volb@example.com',
      verifiedVolunteer: true,
    });
    const admin = await createAuthenticatedAgent(app, {
      role: 'admin',
      email: 't6-admin@example.com',
    });

    // TEST 6: Admin endpoints blocked for volunteer
    const adminRes = await volA.agent.get('/api/analytics/admin');
    assert.equal(adminRes.status, 403);
    const adminUsers = await volA.agent.get('/api/admin/users');
    assert.equal(adminUsers.status, 403);

    // Volunteer cannot hit citizen dashboard summary
    const citDash = await volA.agent.get('/api/requests/citizen-summary');
    assert.equal(citDash.status, 403);

    // TEST 7: Volunteer B cannot edit Volunteer A's resource or approve volunteers
    const resA = await volA.agent
      .post('/api/resources')
      .set('X-CSRF-Token', volA.csrfToken)
      .send({
        category: 'water',
        title: 'Water Tanker',
        quantity: 100,
        unit: 'liters',
        approximateLocation: 'Zone North',
      });
    assert.equal(resA.status, 201);
    const resourceId = resA.body.data.resource.resourceId;

    const editByVolB = await volB.agent
      .patch(`/api/resources/${resourceId}`)
      .set('X-CSRF-Token', volB.csrfToken)
      .send({ quantity: 999 });
    assert.equal(editByVolB.status, 403);

    const approveByVolB = await volB.agent
      .patch(`/api/volunteers/${volA.user.id}/verify`)
      .set('X-CSRF-Token', volB.csrfToken)
      .send({ volunteerStatus: 'verified' });
    assert.equal(approveByVolB.status, 403);

    // Admin still approves cleanly
    const adminVerify = await admin.agent
      .patch(`/api/resources/${resourceId}/verify`)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({ verificationStatus: 'approved' });
    assert.equal(adminVerify.status, 200);
  });

  it('TEST 8, TEST 9 & TEST 10: Admin verifies volunteer -> assigns request -> target volunteer completes -> citizen tracks progress', async () => {
    const citizen = await createAuthenticatedAgent(app, {
      role: 'citizen',
      email: 't8-cit@example.com',
    });
    const vol1 = await createAuthenticatedAgent(app, {
      role: 'volunteer',
      email: 't8-vol1@example.com',
      verifiedVolunteer: false,
    });
    const vol2 = await createAuthenticatedAgent(app, {
      role: 'volunteer',
      email: 't8-vol2@example.com',
      verifiedVolunteer: true,
    });
    const admin = await createAuthenticatedAgent(app, {
      role: 'admin',
      email: 't8-admin@example.com',
    });

    // Unverified vol1 cannot read citizen requests
    const unverifiedRead = await vol1.agent.get('/api/requests');
    assert.equal(unverifiedRead.status, 403);

    // TEST 8: Admin approves vol1
    const approveVol = await admin.agent
      .patch(`/api/volunteers/${vol1.user.id}/verify`)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({ volunteerStatus: 'verified' });
    assert.equal(approveVol.status, 200);
    assert.equal(approveVol.body.data.volunteer.volunteerStatus, 'verified');

    // TEST 10: Citizen creates request
    const createReq = await citizen.agent
      .post('/api/requests')
      .set('X-CSRF-Token', citizen.csrfToken)
      .send({
        category: 'food',
        description: 'Need dry rations for 6 stranded people.',
        approximateLocation: 'Ward 9 Market',
      });
    assert.equal(createReq.status, 201);
    const requestId = createReq.body.data.request.requestId;

    // Admin verifies request
    const verifyReq = await admin.agent
      .patch(`/api/requests/${requestId}/verify`)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({ status: 'verified', verifiedUrgency: 'high' });
    assert.equal(verifyReq.status, 200);

    // TEST 9: Admin assigns to vol1; vol1 sees it, vol2 does NOT
    const assignRes = await admin.agent
      .post('/api/assignments')
      .set('X-CSRF-Token', admin.csrfToken)
      .send({ requestId, volunteerId: vol1.user.id, notes: 'Deliver food packs' });
    assert.equal(assignRes.status, 201);
    const assignmentId = assignRes.body.data.assignment.assignmentId;

    const vol1List = await vol1.agent.get('/api/assignments');
    assert.equal(vol1List.body.data.items.length, 1);
    assert.equal(vol1List.body.data.items[0].assignmentId, assignmentId);

    const vol2List = await vol2.agent.get('/api/assignments');
    assert.equal(vol2List.body.data.items.length, 0);

    // vol2 cannot update vol1's assignment
    const hijackAssign = await vol2.agent
      .patch(`/api/assignments/${assignmentId}/status`)
      .set('X-CSRF-Token', vol2.csrfToken)
      .send({ assignmentStatus: 'completed' });
    assert.equal(hijackAssign.status, 403);

    // vol1 accepts and completes
    await vol1.agent
      .patch(`/api/assignments/${assignmentId}/status`)
      .set('X-CSRF-Token', vol1.csrfToken)
      .send({ assignmentStatus: 'accepted' });
    await vol1.agent
      .patch(`/api/assignments/${assignmentId}/status`)
      .set('X-CSRF-Token', vol1.csrfToken)
      .send({ assignmentStatus: 'completed' });

    // Citizen tracks completed status
    const citDash = await citizen.agent.get('/api/requests/citizen-summary');
    assert.equal(citDash.status, 200);
    assert.equal(citDash.body.data.totals.completedRequests, 1);
    assert.equal(citDash.body.data.recentRequests[0].status, 'completed');
  });

  it('TEST 11 & TEST 12: Page refresh retains role & dashboard; logout invalidates protected pages', async () => {
    const citizen = await createAuthenticatedAgent(app, {
      role: 'citizen',
      email: 't11-cit@example.com',
    });

    // TEST 12: Simulated refresh via /api/auth/me + /api/requests/citizen-summary
    const refreshMe = await citizen.agent.get('/api/auth/me');
    assert.equal(refreshMe.status, 200);
    assert.equal(refreshMe.body.data.user.role, 'citizen');

    // TEST 11: Logout invalidates session
    const logoutRes = await citizen.agent
      .post('/api/auth/logout')
      .set('X-CSRF-Token', citizen.csrfToken);
    assert.equal(logoutRes.status, 200);

    const afterLogoutMe = await citizen.agent.get('/api/auth/me');
    assert.equal(afterLogoutMe.status, 401);
    const afterLogoutDash = await citizen.agent.get('/api/requests/citizen-summary');
    assert.equal(afterLogoutDash.status, 401);
  });

  it('TEST 13 & TEST 14: Rejects role manipulation attempts and expired/invalid JWT tokens', async () => {
    const citizen = await createAuthenticatedAgent(app, {
      role: 'citizen',
      email: 't13-cit@example.com',
    });

    // TEST 13: Role escalation payload rejected & logged
    const tamperRes = await citizen.agent
      .patch('/api/users/profile')
      .set('X-CSRF-Token', citizen.csrfToken)
      .send({ name: 'Hacker', role: 'admin' });
    assert.equal(tamperRes.status, 403);
    assert.equal(tamperRes.body.code, 'ROLE_MODIFICATION_FORBIDDEN');

    const audit = await ActivityLog.findOne({ action: 'UNAUTHORIZED_ROLE_CHANGE_ATTEMPT' }).lean();
    assert.ok(audit);

    // Role remains citizen
    const meRes = await citizen.agent.get('/api/auth/me');
    assert.equal(meRes.body.data.user.role, 'citizen');

    // TEST 14: Expired JWT & invalid JWT rejected
    const expiredJwt = jwt.sign(
      { sub: citizen.user.id, role: 'citizen', jti: 'expired-jti' },
      process.env.JWT_SECRET,
      { expiresIn: '-10s', issuer: 'signalbridge-api', audience: 'signalbridge-web' }
    );
    const expRes = await request(app)
      .get('/api/auth/me')
      .set('Cookie', [`sb_access_token=${expiredJwt}`]);
    assert.equal(expRes.status, 401);
    assert.equal(expRes.body.code, 'SESSION_EXPIRED');

    const badRes = await request(app)
      .get('/api/auth/me')
      .set('Cookie', ['sb_access_token=not.a.valid.jwt']);
    assert.equal(badRes.status, 401);
    assert.equal(badRes.body.code, 'INVALID_TOKEN');
  });

  it('TEST 15: Simultaneous multi-role users maintain strict data isolation', async () => {
    const citA = await createAuthenticatedAgent(app, { role: 'citizen', email: 't15-a@example.com' });
    const citB = await createAuthenticatedAgent(app, { role: 'citizen', email: 't15-b@example.com' });
    const admin = await createAuthenticatedAgent(app, { role: 'admin', email: 't15-adm@example.com' });

    const reqA = await citA.agent
      .post('/api/requests')
      .set('X-CSRF-Token', citA.csrfToken)
      .send({
        category: 'water',
        description: 'Citizen A private emergency request.',
        approximateLocation: 'Street A',
      });
    const reqB = await citB.agent
      .post('/api/requests')
      .set('X-CSRF-Token', citB.csrfToken)
      .send({
        category: 'shelter',
        description: 'Citizen B private emergency request.',
        approximateLocation: 'Street B',
      });

    const dashA = await citA.agent.get('/api/requests/citizen-summary');
    const dashB = await citB.agent.get('/api/requests/citizen-summary');
    const dashAdmin = await admin.agent.get('/api/analytics/admin');

    assert.equal(dashA.body.data.totals.totalRequests, 1);
    assert.equal(dashA.body.data.recentRequests[0].requestId, reqA.body.data.request.requestId);

    assert.equal(dashB.body.data.totals.totalRequests, 1);
    assert.equal(dashB.body.data.recentRequests[0].requestId, reqB.body.data.request.requestId);

    assert.equal(dashAdmin.body.data.totals.totalRequests, 2);
  });
});

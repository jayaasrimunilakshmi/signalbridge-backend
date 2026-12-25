import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clearTestDb, createAuthenticatedAgent, setupTestDb, teardownTestDb } from './testHelpers.js';
import { Notification } from '../src/models/Notification.js';
import { EmergencyRequest } from '../src/models/EmergencyRequest.js';
import { User } from '../src/models/User.js';
import { scanAndEscalateOverdueIncidents } from '../src/services/escalationService.js';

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

describe('Multi-Responder Dispatch, Atomic Acceptance & No-Lost-Request Escalation', () => {
  it('routes one SOS across relevant verified responders, tracks notification ACKs, prevents duplicate acceptance, and escalates cleanly', async () => {
    const citizen = await createAuthenticatedAgent(app, { role: 'citizen', email: 'cit-mr@example.com' });
    const admin = await createAuthenticatedAgent(app, { role: 'admin', email: 'adm-mr@example.com' });

    const rescueUser = await User.create({
      name: 'District Rescue Unit 1',
      email: 'rescue1@example.com',
      passwordHash: '$2a$12$dummyhashplaceholderforunittestonlyabcdefghij',
      role: 'rescue',
      isEmailVerified: true,
      accountStatus: 'active',
      responderVerificationStatus: 'verified',
      volunteerAvailability: 'available',
      serviceArea: 'Adyar',
    });

    const policeOfficer = await createAuthenticatedAgent(app, {
      role: 'citizen', // create helper then upgrade role cleanly for Supertest cookie agent
      email: 'pol-mr@example.com',
    });
    await User.updateOne(
      { _id: policeOfficer.user.id },
      {
        $set: {
          role: 'police',
          responderVerificationStatus: 'verified',
          volunteerAvailability: 'available',
          serviceArea: 'Adyar',
        },
      }
    );

    const rescueResponder = await createAuthenticatedAgent(app, {
      role: 'volunteer',
      email: 'trainedvol@example.com',
      verifiedVolunteer: true,
    });
    await User.updateOne(
      { _id: rescueResponder.user.id },
      {
        $set: {
          volunteerSkills: ['swift_water_rescue', 'boat', 'first aid'],
          trainingCertifications: ['swift_water_rescue'],
          volunteerAvailability: 'available',
          serviceArea: 'Adyar',
        },
      }
    );

    const untrainedVol = await createAuthenticatedAgent(app, {
      role: 'volunteer',
      email: 'untrainedvol@example.com',
      verifiedVolunteer: true,
    });
    await User.updateOne(
      { _id: untrainedVol.user.id },
      {
        $set: {
          volunteerSkills: ['food distribution'],
          volunteerAvailability: 'available',
        },
      }
    );

    // 1. Citizen creates flood rescue SOS
    const createRes = await citizen.agent
      .post('/api/requests')
      .set('X-CSRF-Token', citizen.csrfToken)
      .send({
        category: 'rescue',
        description: '4 trapped on flooded second floor in Adyar riverfront; floodwater rising.',
        approximateLocation: 'Adyar Ward 14',
        priority: 'critical',
      });
    assert.equal(createRes.status, 201);
    const reqId = createRes.body.data.request.requestId;

    // Notifications created for rescue team, police, trained flood responder, and admin — NOT untrained food volunteer
    const notifs = await Notification.find({ incidentId: reqId }).lean();
    const recipientIds = notifs.map((n) => n.recipientId.toString());
    assert.ok(recipientIds.includes(rescueUser._id.toString()));
    assert.ok(recipientIds.includes(policeOfficer.user.id));
    assert.ok(recipientIds.includes(rescueResponder.user.id));
    assert.ok(!recipientIds.includes(untrainedVol.user.id));

    // Untrained general volunteer is blocked from accepting hazardous flood extraction
    const blockedHazardAccept = await untrainedVol.agent
      .post(`/api/requests/${reqId}/accept`)
      .set('X-CSRF-Token', untrainedVol.csrfToken)
      .send({});
    assert.equal(blockedHazardAccept.status, 403);
    assert.equal(blockedHazardAccept.body.code, 'SPECIALIST_SKILL_REQUIRED');

    // Police officer acknowledges their notification separately from display
    const policeNotifsRes = await policeOfficer.agent.get('/api/notifications');
    assert.equal(policeNotifsRes.status, 200);
    const policeNotifId = policeNotifsRes.body.data.items[0].notificationId;
    const ackRes = await policeOfficer.agent
      .patch(`/api/notifications/${policeNotifId}/acknowledge`)
      .set('X-CSRF-Token', policeOfficer.csrfToken)
      .send({});
    assert.equal(ackRes.status, 200);
    assert.equal(ackRes.body.data.notification.deliveryStatus, 'acknowledged');

    // 2. Trained responder accepts atomically -> transitions to ACCEPTED (never RESOLVED)
    const accept1 = await rescueResponder.agent
      .post(`/api/requests/${reqId}/accept`)
      .set('X-CSRF-Token', rescueResponder.csrfToken)
      .send({ notes: 'En route with inflatable boat' });
    assert.equal(accept1.status, 200);
    assert.equal(accept1.body.data.request.incidentState, 'ACCEPTED');
    assert.equal(accept1.body.data.request.status, 'assigned');

    // Second responder attempting to accept same incident hits atomic 409 lock
    const accept2 = await policeOfficer.agent
      .post(`/api/requests/${reqId}/accept`)
      .set('X-CSRF-Token', policeOfficer.csrfToken)
      .send({});
    assert.equal(accept2.status, 409);
    assert.equal(accept2.body.code, 'ALREADY_ASSIGNED');

    // 3. Simulate missed check-in deadline -> escalation monitor transitions to ESCALATED + unconfirmed connectivity
    await EmergencyRequest.updateOne(
      { requestId: reqId },
      { $set: { checkInDeadlineAt: new Date(Date.now() - 60000) } }
    );
    const escalated = await scanAndEscalateOverdueIncidents();
    assert.ok(escalated.includes(reqId));

    const afterEsc = await EmergencyRequest.findOne({ requestId: reqId }).lean();
    assert.equal(afterEsc.incidentState, 'ESCALATED');
    assert.equal(afterEsc.responderConnectivityStatus, 'unconfirmed');
    assert.equal(afterEsc.primaryResponderId, null);
    assert.equal(afterEsc.escalationCount, 1);

    // 4. Backup police responder picks up escalated incident cleanly and confirms resolution
    const backupAccept = await policeOfficer.agent
      .post(`/api/requests/${reqId}/accept`)
      .set('X-CSRF-Token', policeOfficer.csrfToken)
      .send({ notes: 'Police emergency boat deployed for extraction' });
    assert.equal(backupAccept.status, 200);

    const resolveRes = await policeOfficer.agent
      .post(`/api/requests/${reqId}/confirm-resolved`)
      .set('X-CSRF-Token', policeOfficer.csrfToken)
      .send({ notes: 'All 4 residents safely evacuated to relief center.' });
    assert.equal(resolveRes.status, 200);
    assert.equal(resolveRes.body.data.request.incidentState, 'RESOLVED');
    assert.equal(resolveRes.body.data.request.status, 'completed');

    // 5. Coordinator views audit log & analytics
    const adminDash = await admin.agent.get('/api/analytics/admin');
    assert.equal(adminDash.status, 200);
    assert.equal(adminDash.body.data.totals.completedRequests, 1);
  });
});

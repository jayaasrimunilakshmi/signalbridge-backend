import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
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

describe('SignalBridge 2.0 Innovations (AI, Resource Matching, Smart Dispatch, Predictions, Alerts)', () => {
  it('provides explainable AI intelligence overview and shortage detection to coordinators only', async () => {
    const citizen = await createAuthenticatedAgent(app, { role: 'citizen', email: 'aic@example.com' });
    const admin = await createAuthenticatedAgent(app, { role: 'admin', email: 'aia@example.com' });

    await citizen.agent
      .post('/api/requests')
      .set('X-CSRF-Token', citizen.csrfToken)
      .send({
        category: 'medical',
        description: '12 members trapped with unconscious elderly patient needing insulin.',
        approximateLocation: 'Ward 14 Velachery',
      });

    const forbidden = await citizen.agent.get('/api/ai/overview');
    assert.equal(forbidden.status, 403);

    const overviewRes = await admin.agent.get('/api/ai/overview');
    assert.equal(overviewRes.status, 200);
    assert.equal(overviewRes.body.data.queue.length, 1);
    const reqItem = overviewRes.body.data.queue[0];
    assert.equal(reqItem.urgencySuggestion.level, 'critical');
    assert.ok(reqItem.urgencySuggestion.explanationFactors.length >= 1);
    assert.equal(reqItem.urgencySuggestion.shortageWarning.hasShortage, true);
  });

  it('matches resources and ranks verified volunteers for smart dispatch without auto-dispatching', async () => {
    const citizen = await createAuthenticatedAgent(app, { role: 'citizen', email: 'smc@example.com' });
    const vol = await createAuthenticatedAgent(app, {
      role: 'volunteer',
      email: 'smv@example.com',
      verifiedVolunteer: true,
    });
    const admin = await createAuthenticatedAgent(app, { role: 'admin', email: 'sma@example.com' });

    // Volunteer updates skills, area & availability
    await vol.agent
      .patch('/api/users/profile')
      .set('X-CSRF-Token', vol.csrfToken)
      .send({
        volunteerAvailability: 'available',
        serviceArea: 'Velachery Ward 14',
        volunteerSkills: ['Water Distribution', 'First Aid'],
      });

    // Admin creates verified water resource
    await admin.agent
      .post('/api/resources')
      .set('X-CSRF-Token', admin.csrfToken)
      .send({
        category: 'water',
        title: 'Clean Drinking Water Cans',
        quantity: 40,
        unit: 'cans',
        approximateLocation: 'Velachery Community Hall',
        availabilityStatus: 'available',
      });

    // Citizen requests water in Velachery
    const reqRes = await citizen.agent
      .post('/api/requests')
      .set('X-CSRF-Token', citizen.csrfToken)
      .send({
        category: 'water',
        description: 'Need clean drinking water cans for 8 families.',
        approximateLocation: 'Velachery Ward 14',
      });
    const requestId = reqRes.body.data.request.requestId;

    // Resource intelligence matches water supply
    const resIntel = await admin.agent.get('/api/resources/intelligence');
    assert.equal(resIntel.status, 200);
    assert.equal(resIntel.body.data.inventorySummary.availableCount, 1);
    assert.ok(resIntel.body.data.requestMatches[0].recommendations.length >= 1);

    // Smart dispatch ranks volunteer cleanly and requires coordinator approval
    const dispatchRes = await admin.agent.get(`/api/volunteers/smart-dispatch?requestId=${requestId}`);
    assert.equal(dispatchRes.status, 200);
    assert.equal(dispatchRes.body.data.coordinatorApprovalRequired, true);
    assert.equal(dispatchRes.body.data.recommendations.length, 1);
    assert.ok(dispatchRes.body.data.recommendations[0].score >= 80);

    // Citizen blocked from smart dispatch
    const citBlocked = await citizen.agent.get('/api/volunteers/smart-dispatch');
    assert.equal(citBlocked.status, 403);
  });

  it('computes transparent demand predictions and restricts official geo-alert publishing to coordinators', async () => {
    const citizen = await createAuthenticatedAgent(app, { role: 'citizen', email: 'pc@example.com' });
    const admin = await createAuthenticatedAgent(app, { role: 'admin', email: 'pa@example.com' });

    await citizen.agent
      .post('/api/requests')
      .set('X-CSRF-Token', citizen.csrfToken)
      .send({
        category: 'water',
        description: 'Drinking water shortage in coastal ward.',
        approximateLocation: 'Adyar Coastal Zone',
      });

    const predRes = await admin.agent.get('/api/analytics/predictions');
    assert.equal(predRes.status, 200);
    assert.equal(predRes.body.data.dataWindow.sampleSize, 1);
    assert.ok(predRes.body.data.limitations.length > 10);

    // Citizen cannot publish official emergency alert
    const citAlert = await citizen.agent
      .post('/api/alerts')
      .set('X-CSRF-Token', citizen.csrfToken)
      .send({
        title: 'Unauthorized Alert',
        message: 'Should be blocked by backend RBAC.',
        zone: 'Adyar',
        severity: 'critical',
      });
    assert.equal(citAlert.status, 403);

    // Admin publishes official alert -> visible publicly
    const pubAlert = await admin.agent
      .post('/api/alerts')
      .set('X-CSRF-Token', admin.csrfToken)
      .send({
        title: 'High Tide Flood Advisory',
        message: 'Move to verified school shelter in Ward 14.',
        zone: 'Adyar Coastal Zone',
        severity: 'warning',
        category: 'flood',
        expiresInHours: 12,
      });
    assert.equal(pubAlert.status, 201);
    const alertId = pubAlert.body.data.alert.alertId;

    const listAlerts = await request(app).get('/api/alerts/public?zone=Adyar');
    assert.equal(listAlerts.status, 200);
    assert.equal(listAlerts.body.data.alerts.length, 1);

    const deactivate = await admin.agent
      .patch(`/api/alerts/${alertId}/deactivate`)
      .set('X-CSRF-Token', admin.csrfToken);
    assert.equal(deactivate.status, 200);

    // Ad-hoc AI analysis accepts empty approximateLocation string
    const adHocAi = await admin.agent
      .post('/api/ai/analyze')
      .set('X-CSRF-Token', admin.csrfToken)
      .send({
        category: 'water',
        description: 'Need clean drinking water urgently.',
        approximateLocation: '',
      });
    assert.equal(adHocAi.status, 200);
    assert.equal(adHocAi.body.data.analysis.advisoryOnly, true);
  });
});

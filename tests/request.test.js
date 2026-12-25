import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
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

describe('Emergency Request Lifecycle, AI Triage & S3 Presign', () => {
  it('runs end-to-end request -> AI check -> verify -> assign -> complete -> public analytics', async () => {
    const citizen = await createAuthenticatedAgent(app, { role: 'citizen', email: 'c@example.com' });
    const volunteer = await createAuthenticatedAgent(app, {
      role: 'volunteer',
      email: 'v@example.com',
      verifiedVolunteer: true,
    });
    const admin = await createAuthenticatedAgent(app, { role: 'admin', email: 'a@example.com' });

    // Citizen creates request
    const createRes = await citizen.agent
      .post('/api/requests')
      .set('X-CSRF-Token', citizen.csrfToken)
      .send({
        category: 'medical',
        description: 'Elderly person unconscious and severe bleeding near flooded bridge.',
        approximateLocation: 'North Bridge, Ward 4',
      });
    assert.equal(createRes.status, 201);
    const reqDoc = createRes.body.data.request;
    assert.equal(reqDoc.urgencySuggestion.level, 'critical');

    // Citizen edits request while pending
    const editRes = await citizen.agent
      .patch(`/api/requests/${reqDoc.requestId}`)
      .set('X-CSRF-Token', citizen.csrfToken)
      .send({ approximateLocation: 'North Bridge East Gate, Ward 4' });
    assert.equal(editRes.status, 200);

    // Admin runs AI duplicate/triage check & verifies request
    const aiRes = await admin.agent
      .post('/api/ai/analyze')
      .set('X-CSRF-Token', admin.csrfToken)
      .send({
        requestId: reqDoc.requestId,
        category: 'medical',
        description: reqDoc.description,
        approximateLocation: 'North Bridge East Gate, Ward 4',
      });
    assert.equal(aiRes.status, 200);
    assert.equal(aiRes.body.data.analysis.advisoryOnly, true);

    const verifyRes = await admin.agent
      .patch(`/api/requests/${reqDoc.requestId}/verify`)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({ status: 'verified', verifiedUrgency: 'critical', verificationNotes: 'Confirmed' });
    assert.equal(verifyRes.status, 200);

    // Admin assigns to verified volunteer
    const assignRes = await admin.agent
      .post('/api/assignments')
      .set('X-CSRF-Token', admin.csrfToken)
      .send({
        requestId: reqDoc.requestId,
        volunteerId: volunteer.user.id,
        notes: 'Bring trauma first aid kit.',
      });
    assert.equal(assignRes.status, 201);
    const assignmentId = assignRes.body.data.assignment.assignmentId;

    // Volunteer accepts and completes
    const acceptRes = await volunteer.agent
      .patch(`/api/assignments/${assignmentId}/status`)
      .set('X-CSRF-Token', volunteer.csrfToken)
      .send({ assignmentStatus: 'accepted' });
    assert.equal(acceptRes.status, 200);

    const completeRes = await volunteer.agent
      .patch(`/api/assignments/${assignmentId}/status`)
      .set('X-CSRF-Token', volunteer.csrfToken)
      .send({ assignmentStatus: 'completed' });
    assert.equal(completeRes.status, 200);

    // Public analytics reflects real DB state
    const pubStats = await request(app).get('/api/analytics/public');
    assert.equal(pubStats.status, 200);
    assert.equal(pubStats.body.data.totalRequests, 1);
    assert.equal(pubStats.body.data.completedRequests, 1);
  });

  it('validates attachment MIME type and size for S3/local presign', async () => {
    const citizen = await createAuthenticatedAgent(app, { role: 'citizen', email: 'att@example.com' });
    const created = await citizen.agent
      .post('/api/requests')
      .set('X-CSRF-Token', citizen.csrfToken)
      .send({
        category: 'shelter',
        description: 'Roof damaged by heavy wind and rain.',
        approximateLocation: 'Sector 8',
      });
    const reqId = created.body.data.request.requestId;

    const badMime = await citizen.agent
      .post(`/api/requests/${reqId}/attachments/presign`)
      .set('X-CSRF-Token', citizen.csrfToken)
      .send({ fileName: 'payload.exe', mimeType: 'application/x-msdownload', size: 1024 });
    assert.equal(badMime.status, 400);

    const goodPresign = await citizen.agent
      .post(`/api/requests/${reqId}/attachments/presign`)
      .set('X-CSRF-Token', citizen.csrfToken)
      .send({ fileName: 'damage.png', mimeType: 'image/png', size: 16 });
    assert.equal(goodPresign.status, 200);
    assert.ok(goodPresign.body.data.key.includes(reqId));

    // Upload local attachment fallback and verify ownership-enforced download
    const uploadRes = await citizen.agent
      .post(`/api/requests/${reqId}/attachments/local-upload`)
      .set('X-CSRF-Token', citizen.csrfToken)
      .send({
        key: goodPresign.body.data.key,
        fileName: 'damage.png',
        mimeType: 'image/png',
        base64Data: Buffer.from('fake-png-content').toString('base64'),
      });
    assert.equal(uploadRes.status, 200);

    const ownerDownload = await citizen.agent.get(
      `/api/requests/attachments/local-file?key=${encodeURIComponent(goodPresign.body.data.key)}`
    );
    assert.equal(ownerDownload.status, 200);

    const otherCitizen = await createAuthenticatedAgent(app, {
      role: 'citizen',
      email: 'otheratt@example.com',
    });
    const stolenDownload = await otherCitizen.agent.get(
      `/api/requests/attachments/local-file?key=${encodeURIComponent(goodPresign.body.data.key)}`
    );
    assert.equal(stolenDownload.status, 403);

    // Request with timezone-offset offlineCreatedAt succeeds
    const tzReq = await citizen.agent
      .post('/api/requests')
      .set('X-CSRF-Token', citizen.csrfToken)
      .send({
        category: 'water',
        description: 'Need clean water near bus stand.',
        approximateLocation: 'Zone 2',
        offlineOrigin: true,
        offlineCreatedAt: '2026-12-25T11:30:00+05:30',
      });
    assert.equal(tzReq.status, 201);

    // Missing physical attachment file on disk returns 404 cleanly instead of 500
    const missingPresign = await citizen.agent
      .post(`/api/requests/${tzReq.body.data.request.requestId}/attachments/presign`)
      .set('X-CSRF-Token', citizen.csrfToken)
      .send({ fileName: 'missing.png', mimeType: 'image/png', size: 16 });
    assert.equal(missingPresign.status, 200);
    const missingDownload = await citizen.agent.get(
      `/api/requests/attachments/local-file?key=${encodeURIComponent(missingPresign.body.data.key)}`
    );
    assert.equal(missingDownload.status, 404);

    const uploadsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../uploads/requests', reqId);
    await fs.rm(uploadsDir, { recursive: true, force: true });
  });
});

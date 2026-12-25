import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { clearTestDb, createAuthenticatedAgent, extractCookieValue, setupTestDb, teardownTestDb } from './testHelpers.js';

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

describe('Authentication & Session Security', () => {
  it('blocks self-registration as admin', async () => {
    const res = await request(app).post('/api/auth/register').send({
      name: 'Fake Admin',
      email: 'fakeadmin@example.com',
      password: 'Password123!',
      confirmPassword: 'Password123!',
      role: 'admin',
      acceptedTerms: true,
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.success, false);
  });

  it('requires email verification before login and issues HttpOnly JWT cookie', async () => {
    const reg = await request(app).post('/api/auth/register').send({
      name: 'Meera Citizen',
      email: 'meera@example.com',
      password: 'Password123!',
      confirmPassword: 'Password123!',
      role: 'citizen',
      preferredLanguage: 'ta',
      acceptedTerms: true,
    });
    assert.equal(reg.status, 201);
    const devToken = reg.body?.data?.emailDelivery?.devVerificationToken;
    assert.ok(devToken);

    // Login before verification must fail
    const unverifiedLogin = await request(app).post('/api/auth/login').send({
      email: 'meera@example.com',
      password: 'Password123!',
    });
    assert.equal(unverifiedLogin.status, 403);
    assert.equal(unverifiedLogin.body.code, 'EMAIL_NOT_VERIFIED');

    // Verify email
    const verifyRes = await request(app).post('/api/auth/verify-email').send({ token: devToken });
    assert.equal(verifyRes.status, 200);

    // Login succeeds with HttpOnly cookie
    const loginRes = await request(app).post('/api/auth/login').send({
      email: 'meera@example.com',
      password: 'Password123!',
    });
    assert.equal(loginRes.status, 200);
    const cookies = loginRes.headers['set-cookie'] || [];
    const authCookie = cookies.find((c) => c.startsWith('sb_access_token='));
    assert.ok(authCookie && authCookie.includes('HttpOnly'));
  });

  it('enforces CSRF protection on cookie-authenticated mutations and invalidates session on logout', async () => {
    const { csrfToken, cookies } = await createAuthenticatedAgent(app, {
      role: 'citizen',
      email: 'csrf@example.com',
    });

    // Missing CSRF header -> 403
    const noCsrf = await request(app)
      .post('/api/requests')
      .set('Cookie', cookies)
      .send({
        category: 'water',
        description: 'Need clean drinking water urgently.',
        approximateLocation: 'Ward 5',
      });
    assert.equal(noCsrf.status, 403);
    assert.equal(noCsrf.body.code, 'CSRF_INVALID');

    // Valid CSRF header -> 201
    const withCsrf = await request(app)
      .post('/api/requests')
      .set('Cookie', cookies)
      .set('X-CSRF-Token', csrfToken)
      .send({
        category: 'water',
        description: 'Need clean drinking water urgently.',
        approximateLocation: 'Ward 5',
      });
    assert.equal(withCsrf.status, 201);

    // Logout revokes session server-side
    const logoutRes = await request(app)
      .post('/api/auth/logout')
      .set('Cookie', cookies)
      .set('X-CSRF-Token', csrfToken);
    assert.equal(logoutRes.status, 200);

    // Replaying old cookie after logout must fail
    const replay = await request(app).get('/api/auth/me').set('Cookie', cookies);
    assert.equal(replay.status, 401);
    assert.equal(replay.body.code, 'SESSION_REVOKED');
  });

  it('handles forgot/reset password safely without email enumeration and revokes sessions', async () => {
    const { cookies } = await createAuthenticatedAgent(app, {
      role: 'citizen',
      email: 'reset@example.com',
    });

    // Non-existent email returns same 200 safe response
    const unknownReset = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: 'nobody@example.com' });
    assert.equal(unknownReset.status, 200);

    const knownReset = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: 'reset@example.com' });
    assert.equal(knownReset.status, 200);
    const resetToken = knownReset.body?.data?.devResetToken;
    assert.ok(resetToken);

    const completeReset = await request(app).post('/api/auth/reset-password').send({
      token: resetToken,
      password: 'NewPassword456!',
      confirmPassword: 'NewPassword456!',
    });
    assert.equal(completeReset.status, 200);

    // Old session invalidated
    const oldSessionRes = await request(app).get('/api/auth/me').set('Cookie', cookies);
    assert.equal(oldSessionRes.status, 401);

    // New password works
    const newLogin = await request(app).post('/api/auth/login').send({
      email: 'reset@example.com',
      password: 'NewPassword456!',
    });
    assert.equal(newLogin.status, 200);
    assert.ok(extractCookieValue(newLogin.headers['set-cookie'], 'sb_access_token'));
  });

  it('updates profile settings, changes password, and revokes other active sessions', async () => {
    const first = await createAuthenticatedAgent(app, {
      role: 'citizen',
      email: 'settings@example.com',
      name: 'Original Name',
    });

    // Second login creates another active session
    const secondLogin = await request(app).post('/api/auth/login').send({
      email: 'settings@example.com',
      password: 'Password123!',
    });
    assert.equal(secondLogin.status, 200);
    const secondCookies = secondLogin.headers['set-cookie'];

    // Update profile
    const patchRes = await first.agent
      .patch('/api/users/profile')
      .set('X-CSRF-Token', first.csrfToken)
      .send({ name: 'Updated Name', phone: '+91 90000 11111', preferredLanguage: 'ta' });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.body.data.user.name, 'Updated Name');
    assert.equal(patchRes.body.data.user.preferredLanguage, 'ta');

    // List active sessions (should see 2)
    const sessionsRes = await first.agent.get('/api/users/sessions');
    assert.equal(sessionsRes.status, 200);
    assert.equal(sessionsRes.body.data.items.length, 2);

    // Change password with wrong current password fails
    const badPwdRes = await first.agent
      .post('/api/users/change-password')
      .set('X-CSRF-Token', first.csrfToken)
      .send({
        currentPassword: 'WrongPassword1!',
        newPassword: 'StrongerPassword99!',
        confirmPassword: 'StrongerPassword99!',
      });
    assert.equal(badPwdRes.status, 401);

    // Change password succeeds and revokes second session while keeping first session active
    const okPwdRes = await first.agent
      .post('/api/users/change-password')
      .set('X-CSRF-Token', first.csrfToken)
      .send({
        currentPassword: 'Password123!',
        newPassword: 'StrongerPassword99!',
        confirmPassword: 'StrongerPassword99!',
      });
    assert.equal(okPwdRes.status, 200);
    assert.equal(okPwdRes.body.data.revokedOtherSessions, 1);

    const firstStillValid = await first.agent.get('/api/auth/me');
    assert.equal(firstStillValid.status, 200);

    const secondRevoked = await request(app).get('/api/auth/me').set('Cookie', secondCookies);
    assert.equal(secondRevoked.status, 401);
  });

  it('registers all 5 public roles with pending responder verification, validates phone, rejects duplicates, and allows production Vercel CORS + cross-site cookies', async () => {
    // Reject invalid phone format
    const invalidPhone = await request(app).post('/api/auth/register').send({
      name: 'Bad Phone User',
      email: 'badphone@example.com',
      phone: 'abc-not-phone',
      password: 'Password123!',
      confirmPassword: 'Password123!',
      role: 'citizen',
      acceptedTerms: true,
    });
    assert.equal(invalidPhone.status, 400);
    assert.equal(invalidPhone.body.code, 'VALIDATION_ERROR');

    const roles = [
      { role: 'citizen', email: 'cit-role@example.com' },
      { role: 'volunteer', email: 'vol-role@example.com', serviceArea: 'Velachery' },
      { role: 'police', email: 'pol-role@example.com', department: 'J-7 Police', badgeReference: 'POL-101' },
      { role: 'ambulance', email: 'amb-role@example.com', department: '108 EMS', badgeReference: 'EMS-202' },
      { role: 'rescue', email: 'res-role@example.com', department: 'SDRF Unit', badgeReference: 'RES-303' },
    ];

    for (const r of roles) {
      const res = await request(app).post('/api/auth/register').send({
        name: `Role ${r.role}`,
        email: r.email,
        phone: '+91 98765 43210',
        password: 'Password123!',
        confirmPassword: 'Password123!',
        role: r.role,
        serviceArea: r.serviceArea || '',
        department: r.department || '',
        badgeReference: r.badgeReference || '',
        acceptedTerms: true,
      });
      assert.equal(res.status, 201);
      assert.equal(res.body.data.user.role, r.role);
      assert.equal(res.body.data.user.phone, '+91 98765 43210');

      if (r.role === 'citizen') {
        assert.equal(res.body.data.user.responderVerificationStatus, 'none');
      } else {
        assert.equal(res.body.data.user.responderVerificationStatus, 'pending');
        if (r.role === 'volunteer') {
          assert.equal(res.body.data.user.volunteerStatus, 'pending');
        }
      }
    }

    // Duplicate email -> 409 REGISTRATION_CONFLICT
    const dupRes = await request(app).post('/api/auth/register').send({
      name: 'Duplicate Citizen',
      email: 'cit-role@example.com',
      phone: '+91 98765 43210',
      password: 'Password123!',
      confirmPassword: 'Password123!',
      role: 'citizen',
      acceptedTerms: true,
    });
    assert.equal(dupRes.status, 409);
    assert.equal(dupRes.body.code, 'REGISTRATION_CONFLICT');

    // CORS preflight from https://signalbridge-frontend.vercel.app
    const corsRes = await request(app)
      .options('/api/auth/register')
      .set('Origin', 'https://signalbridge-frontend.vercel.app')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type,x-csrf-token');
    assert.equal(corsRes.status, 204);
    assert.equal(corsRes.headers['access-control-allow-origin'], 'https://signalbridge-frontend.vercel.app');
    assert.equal(corsRes.headers['access-control-allow-credentials'], 'true');

    // Cross-site HTTPS request issues SameSite=None; Secure CSRF cookie
    const crossSiteCsrf = await request(app)
      .get('/api/auth/csrf-token')
      .set('Origin', 'https://signalbridge-frontend.vercel.app')
      .set('Host', 'signalbridge-backend-lxhl.onrender.com')
      .set('X-Forwarded-Proto', 'https');
    assert.equal(crossSiteCsrf.status, 200);
    const csrfCookieHeader = (crossSiteCsrf.headers['set-cookie'] || [])[0] || '';
    assert.ok(csrfCookieHeader.includes('SameSite=None'));
    assert.ok(csrfCookieHeader.includes('Secure'));
  });
});

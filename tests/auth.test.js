import net from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { clearTestDb, createAuthenticatedAgent, extractCookieValue, setupTestDb, teardownTestDb } from './testHelpers.js';
import { getEmailConfigStatus, resolveFrontendOrigin, sendTransactionalEmail } from '../src/services/emailService.js';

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

  it('supports Nodemailer SMTP detection, avoids fake production delivery, and lets unverified users resend verification to sign in without data loss', async () => {
    // SMTP config detection & production honesty when unconfigured
    const prevEnv = {
      NODE_ENV: process.env.NODE_ENV,
      SMTP_HOST: process.env.SMTP_HOST,
      SMTP_USER: process.env.SMTP_USER,
      SMTP_PASS: process.env.SMTP_PASS,
      FRONTEND_URL: process.env.FRONTEND_URL,
    };

    try {
      process.env.SMTP_HOST = 'smtp.example.org';
      process.env.SMTP_USER = 'mailer@example.org';
      process.env.SMTP_PASS = 'secret-pass';
      const smtpStatus = getEmailConfigStatus();
      assert.equal(smtpStatus.configured, true);
      assert.equal(smtpStatus.provider, 'smtp');

      delete process.env.SMTP_HOST;
      delete process.env.SMTP_USER;
      delete process.env.SMTP_PASS;
      process.env.NODE_ENV = 'production';
      delete process.env.FRONTEND_URL;

      assert.equal(resolveFrontendOrigin(), 'https://signalbridge-frontend.vercel.app');
      const unconfiguredStatus = getEmailConfigStatus();
      assert.equal(unconfiguredStatus.configured, false);
      assert.equal(unconfiguredStatus.provider, 'unconfigured');

      const prodFailResult = await sendTransactionalEmail({
        to: 'user@example.com',
        subject: 'Test',
        textBody: 'Body',
        htmlBody: '<p>Body</p>',
      });
      assert.equal(prodFailResult.delivered, false);
      assert.equal(prodFailResult.provider, 'unconfigured');
    } finally {
      Object.assign(process.env, prevEnv);
      if (prevEnv.SMTP_HOST === undefined) delete process.env.SMTP_HOST;
      if (prevEnv.SMTP_USER === undefined) delete process.env.SMTP_USER;
      if (prevEnv.SMTP_PASS === undefined) delete process.env.SMTP_PASS;
      if (prevEnv.FRONTEND_URL === undefined) delete process.env.FRONTEND_URL;
    }

    // Resend verification activates existing user without losing profile/role data
    const reg = await request(app).post('/api/auth/register').send({
      name: 'Resend User',
      email: 'resend-test@example.com',
      phone: '+91 98765 11223',
      password: 'Password123!',
      confirmPassword: 'Password123!',
      role: 'volunteer',
      serviceArea: 'Adyar',
      acceptedTerms: true,
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.body.data.user.isEmailVerified, false);

    const resendRes = await request(app)
      .post('/api/auth/resend-verification')
      .send({ email: 'resend-test@example.com' });
    assert.equal(resendRes.status, 200);
    const freshToken = resendRes.body?.data?.devVerificationToken;
    assert.ok(freshToken);

    const verifyRes = await request(app)
      .post('/api/auth/verify-email')
      .send({ token: freshToken });
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.body.data.user.isEmailVerified, true);
    assert.equal(verifyRes.body.data.user.accountStatus, 'active');
    assert.equal(verifyRes.body.data.user.name, 'Resend User');
    assert.equal(verifyRes.body.data.user.phone, '+91 98765 11223');
    assert.equal(verifyRes.body.data.user.serviceArea, 'Adyar');

    const loginAfter = await request(app).post('/api/auth/login').send({
      email: 'resend-test@example.com',
      password: 'Password123!',
    });
    assert.equal(loginAfter.status, 200);
    assert.equal(loginAfter.body.data.user.email, 'resend-test@example.com');

    // /api/health exposes non-secret email status
    const healthRes = await request(app).get('/api/health');
    assert.equal(healthRes.status, 200);
    assert.ok('emailProvider' in healthRes.body);
    assert.ok('emailConfigured' in healthRes.body);
  });

  it('delivers actual SMTP verification email containing working link and token, validates expiry, and enables login', async () => {
    const capturedMessages = [];
    const smtpServer = net.createServer((socket) => {
      let dataMode = false;
      let rawBody = '';
      socket.write('220 localhost ESMTP SignalBridgeTest\r\n');
      socket.on('data', (chunk) => {
        const text = chunk.toString('utf8');
        if (dataMode) {
          rawBody += text;
          if (rawBody.includes('\r\n.\r\n')) {
            capturedMessages.push(rawBody);
            dataMode = false;
            rawBody = '';
            socket.write('250 2.0.0 OK queued\r\n');
          }
          return;
        }
        const upper = text.trim().toUpperCase();
        if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
          socket.write('250-localhost\r\n250 AUTH PLAIN LOGIN\r\n');
        } else if (upper.startsWith('AUTH')) {
          socket.write('235 2.7.0 Authentication successful\r\n');
        } else if (upper.startsWith('MAIL FROM') || upper.startsWith('RCPT TO')) {
          socket.write('250 2.1.0 OK\r\n');
        } else if (upper === 'DATA') {
          dataMode = true;
          socket.write('354 Start mail input; end with <CRLF>.<CRLF>\r\n');
        } else if (upper === 'QUIT') {
          socket.write('221 2.0.0 Bye\r\n');
          socket.end();
        } else {
          socket.write('250 OK\r\n');
        }
      });
    });

    await new Promise((resolve) => smtpServer.listen(0, '127.0.0.1', resolve));
    const { port } = smtpServer.address();

    const prevEnv = {
      SMTP_HOST: process.env.SMTP_HOST,
      SMTP_PORT: process.env.SMTP_PORT,
      SMTP_SECURE: process.env.SMTP_SECURE,
      SMTP_USER: process.env.SMTP_USER,
      SMTP_PASS: process.env.SMTP_PASS,
      SMTP_FROM: process.env.SMTP_FROM,
      FRONTEND_URL: process.env.FRONTEND_URL,
    };

    try {
      process.env.SMTP_HOST = '127.0.0.1';
      process.env.SMTP_PORT = String(port);
      process.env.SMTP_SECURE = 'false';
      process.env.SMTP_USER = 'testmailer@gmail.com';
      process.env.SMTP_PASS = 'abcd efgh ijkl mnop';
      process.env.SMTP_FROM = 'testmailer@gmail.com';
      process.env.FRONTEND_URL = 'https://signalbridge-frontend.vercel.app';

      // Register user -> SMTP delivers verification link & token
      const regRes = await request(app).post('/api/auth/register').send({
        name: 'Gmail SMTP User',
        email: 'smtp-user@gmail.com',
        phone: '+91 98765 00001',
        password: 'Password123!',
        confirmPassword: 'Password123!',
        role: 'citizen',
        acceptedTerms: true,
      });
      assert.equal(regRes.status, 201);
      assert.equal(regRes.body.data.emailDelivery.delivered, true);
      assert.equal(regRes.body.data.emailDelivery.provider, 'smtp');
      assert.equal(capturedMessages.length, 1);

      const deliveredMime = capturedMessages[0].replace(/=\r\n/g, '').replace(/=3D/g, '=');
      const tokenMatch = deliveredMime.match(/https:\/\/signalbridge-frontend\.vercel\.app\/verify-email\?token=([a-f0-9]{64})/i);
      assert.ok(tokenMatch, 'Delivered SMTP email must contain Vercel verification URL with 64-char hex token');

      // Login must remain blocked prior to verification
      const blocked = await request(app).post('/api/auth/login').send({
        email: 'smtp-user@gmail.com',
        password: 'Password123!',
      });
      assert.equal(blocked.status, 403);
      assert.equal(blocked.body.code, 'EMAIL_NOT_VERIFIED');

      // Resend verification dispatches a second SMTP message with a fresh valid token
      const resendRes = await request(app)
        .post('/api/auth/resend-verification')
        .send({ email: 'smtp-user@gmail.com' });
      assert.equal(resendRes.status, 200);
      assert.equal(resendRes.body.data.emailDelivery.delivered, true);
      assert.equal(resendRes.body.data.emailDelivery.provider, 'smtp');
      assert.equal(capturedMessages.length, 2);

      const freshMime = capturedMessages[1].replace(/=\r\n/g, '').replace(/=3D/g, '=');
      const freshMatch = freshMime.match(/https:\/\/signalbridge-frontend\.vercel\.app\/verify-email\?token=([a-f0-9]{64})/i);
      assert.ok(freshMatch);

      // Verify using token extracted from delivered SMTP email
      const verifyRes = await request(app)
        .post('/api/auth/verify-email')
        .send({ token: freshMatch[1] });
      assert.equal(verifyRes.status, 200);
      assert.equal(verifyRes.body.data.user.isEmailVerified, true);

      // Login succeeds only after verification
      const loginOk = await request(app).post('/api/auth/login').send({
        email: 'smtp-user@gmail.com',
        password: 'Password123!',
      });
      assert.equal(loginOk.status, 200);
      assert.equal(loginOk.body.data.user.email, 'smtp-user@gmail.com');

      // Reject expired verification token
      const { User } = await import('../src/models/User.js');
      const { hashToken } = await import('../src/utils/crypto.js');
      const expiredRaw = 'a'.repeat(64);
      await User.updateOne(
        { email: 'smtp-user@gmail.com' },
        {
          $set: {
            emailVerificationTokenHash: hashToken(expiredRaw),
            emailVerificationExpires: new Date(Date.now() - 60000),
          },
        }
      );
      const expiredRes = await request(app)
        .post('/api/auth/verify-email')
        .send({ token: expiredRaw });
      assert.equal(expiredRes.status, 400);
      assert.equal(expiredRes.body.code, 'INVALID_VERIFICATION_TOKEN');
    } finally {
      Object.assign(process.env, prevEnv);
      for (const k of Object.keys(prevEnv)) {
        if (prevEnv[k] === undefined) delete process.env[k];
      }
      await new Promise((resolve) => smtpServer.close(resolve));
    }
  });

  it('prefers HTTPS Email API (Brevo/Resend) for Render Free tier, fast-fails hung SMTP without blocking registration, and allows Vercel preview CORS', async () => {
    const prevEnv = {
      BREVO_API_KEY: process.env.BREVO_API_KEY,
      RESEND_API_KEY: process.env.RESEND_API_KEY,
      EMAIL_FROM: process.env.EMAIL_FROM,
      SMTP_HOST: process.env.SMTP_HOST,
      SMTP_PORT: process.env.SMTP_PORT,
      SMTP_SECURE: process.env.SMTP_SECURE,
      SMTP_USER: process.env.SMTP_USER,
      SMTP_PASS: process.env.SMTP_PASS,
    };
    const origFetch = globalThis.fetch;

    // Silent TCP server that accepts connections but never responds (simulates blocked SMTP greeting / timeout)
    const hungSmtpServer = net.createServer(() => {});
    await new Promise((resolve) => hungSmtpServer.listen(0, '127.0.0.1', resolve));
    const { port: hungPort } = hungSmtpServer.address();

    try {
      // 1. Brevo HTTPS API works cleanly over port 443
      process.env.BREVO_API_KEY = 'xkeysib-test-only';
      process.env.EMAIL_FROM = 'alerts@gmail.com';
      const brevoStatus = getEmailConfigStatus();
      assert.equal(brevoStatus.configured, true);
      assert.equal(brevoStatus.provider, 'brevo-api');
      assert.equal(brevoStatus.transportType, 'https');

      let fetchUrl = '';
      globalThis.fetch = async (url) => {
        fetchUrl = String(url);
        return new Response(JSON.stringify({ messageId: '<brevo-test-id>' }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      };

      const brevoRes = await sendTransactionalEmail({
        to: 'citizen@gmail.com',
        subject: 'Verify',
        textBody: 'Token',
        htmlBody: '<p>Token</p>',
      });
      assert.equal(fetchUrl, 'https://api.brevo.com/v3/smtp/email');
      assert.equal(brevoRes.delivered, true);
      assert.equal(brevoRes.provider, 'brevo-api');

      // 2. Hung SMTP fails cleanly in ~5-7s without crashing or blocking registration
      delete process.env.BREVO_API_KEY;
      process.env.SMTP_HOST = '127.0.0.1';
      process.env.SMTP_PORT = String(hungPort);
      process.env.SMTP_SECURE = 'false';
      process.env.SMTP_USER = 'test@gmail.com';
      process.env.SMTP_PASS = 'pass';

      const t0 = Date.now();
      const regTimeoutSafe = await request(app).post('/api/auth/register').send({
        name: 'Hung SMTP Resilient',
        email: 'hung-smtp@example.com',
        phone: '+91 98765 22222',
        password: 'Password123!',
        confirmPassword: 'Password123!',
        role: 'citizen',
        acceptedTerms: true,
      });
      const elapsed = Date.now() - t0;
      assert.equal(regTimeoutSafe.status, 201);
      assert.equal(regTimeoutSafe.body.data.emailDelivery.delivered, false);
      assert.match(regTimeoutSafe.body.data.emailDelivery.error, /timed out/i);
      assert.ok(elapsed < 10000, `Expected fast fail-safe < 10s, got ${elapsed}ms`);

      // 3. Vercel preview deployment origin allowed by CORS
      const previewCors = await request(app)
        .options('/api/auth/register')
        .set('Origin', 'https://signalbridge-frontend-git-main-team.vercel.app')
        .set('Access-Control-Request-Method', 'POST');
      assert.equal(previewCors.status, 204);
      assert.equal(
        previewCors.headers['access-control-allow-origin'],
        'https://signalbridge-frontend-git-main-team.vercel.app'
      );
    } finally {
      globalThis.fetch = origFetch;
      Object.assign(process.env, prevEnv);
      for (const k of Object.keys(prevEnv)) {
        if (prevEnv[k] === undefined) delete process.env[k];
      }
      await new Promise((resolve) => hungSmtpServer.close(resolve));
    }
  });
});

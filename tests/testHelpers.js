import fs from 'fs';
import path from 'path';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'signalbridge-test-secret-key-minimum-32-chars';

import { createApp } from '../src/app.js';
import { User } from '../src/models/User.js';

let mongod = null;

function findLocalMongodBinary() {
  if (process.env.MONGOMS_SYSTEM_BINARY && fs.existsSync(process.env.MONGOMS_SYSTEM_BINARY)) {
    return process.env.MONGOMS_SYSTEM_BINARY;
  }
  const winBase = 'C:\\Program Files\\MongoDB\\Server';
  if (fs.existsSync(winBase)) {
    const versions = fs.readdirSync(winBase).sort().reverse();
    for (const ver of versions) {
      const candidate = path.join(winBase, ver, 'bin', 'mongod.exe');
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

export async function setupTestDb() {
  if (!mongod) {
    const systemBinary = findLocalMongodBinary();
    mongod = await MongoMemoryServer.create(
      systemBinary ? { binary: { systemBinary } } : {}
    );
    const uri = mongod.getUri();
    await mongoose.connect(uri);
  }
  return createApp();
}

export async function clearTestDb() {
  const collections = mongoose.connection.collections;
  for (const key of Object.keys(collections)) {
    await collections[key].deleteMany({});
  }
}

export async function teardownTestDb() {
  await mongoose.disconnect();
  if (mongod) {
    await mongod.stop();
    mongod = null;
  }
}

export function extractCookieValue(setCookieHeaders = [], name) {
  for (const header of setCookieHeaders) {
    if (header.startsWith(`${name}=`)) {
      return header.split(';')[0].split('=').slice(1).join('=');
    }
  }
  return null;
}

export async function createAuthenticatedAgent(app, { role = 'citizen', email, name = 'Test User', verifiedVolunteer = false } = {}) {
  const agent = request.agent(app);
  const password = 'Password123!';

  if (role === 'admin') {
    const passwordHash = await bcrypt.hash(password, 10);
    await User.create({
      name,
      email,
      passwordHash,
      role: 'admin',
      isEmailVerified: true,
      accountStatus: 'active',
    });
  } else {
    const regRes = await agent.post('/api/auth/register').send({
      name,
      email,
      password,
      confirmPassword: password,
      preferredLanguage: 'en',
      role,
      acceptedTerms: true,
      serviceArea: role === 'volunteer' ? 'South Zone' : '',
    });
    const token = regRes.body?.data?.emailDelivery?.devVerificationToken;
    await agent.post('/api/auth/verify-email').send({ token });

    if (['volunteer', 'police', 'ambulance', 'rescue'].includes(role) && verifiedVolunteer) {
      await User.updateOne(
        { email },
        {
          $set: {
            ...(role === 'volunteer' ? { volunteerStatus: 'verified' } : {}),
            responderVerificationStatus: 'verified',
          },
        }
      );
    }
  }

  const loginRes = await agent.post('/api/auth/login').send({ email, password });
  if (loginRes.status !== 200) {
    throw new Error(`Test login failed for ${email}: HTTP ${loginRes.status} ${JSON.stringify(loginRes.body)}`);
  }
  const csrfToken = extractCookieValue(loginRes.headers['set-cookie'], 'sb_csrf_token') || loginRes.body?.data?.csrfToken;
  const user = loginRes.body?.data?.user;

  return { agent, csrfToken, user, cookies: loginRes.headers['set-cookie'] };
}

import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';

let memoryServer = null;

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

/**
 * Connect to MongoDB Atlas (or optional in-memory MongoDB for local testing).
 */
let pending = null;

// Serverless (Vercel) reuses warm instances, so share one connection.
export function connectDatabase() {
  if (mongoose.connection.readyState === 1) return Promise.resolve(mongoose.connection);
  pending ||= openConnection().finally(() => { pending = null; });
  return pending;
}

async function openConnection() {
  const useMemory = process.env.USE_IN_MEMORY_DB === 'true';
  let uri = process.env.MONGODB_URI;

  if (useMemory && process.env.NODE_ENV === 'production') {
    console.warn('[DB] Ignoring USE_IN_MEMORY_DB=true in production; connecting to MONGODB_URI.');
  }

  if (useMemory && process.env.NODE_ENV !== 'production') {
    const { MongoMemoryServer } = await import('mongodb-memory-server');
    const systemBinary = findLocalMongodBinary();
    memoryServer = await MongoMemoryServer.create(
      systemBinary ? { binary: { systemBinary } } : {}
    );
    uri = memoryServer.getUri();
    console.log('[DB] Using ephemeral in-memory MongoDB instance for local development.');
  }

  if (!uri) {
    throw new Error(
      'MONGODB_URI is not defined. Set MONGODB_URI in backend/.env or enable USE_IN_MEMORY_DB=true for local development.'
    );
  }

  mongoose.set('strictQuery', true);

  await mongoose.connect(uri, {
    autoIndex: true, // unique and TTL indexes must exist on Atlas too
    serverSelectionTimeoutMS: 10000,
  });

  console.log(`[DB] Connected to MongoDB (${mongoose.connection.name})`);
  return mongoose.connection;
}

export async function disconnectDatabase() {
  await mongoose.disconnect();
  if (memoryServer) {
    await memoryServer.stop();
    memoryServer = null;
  }
}

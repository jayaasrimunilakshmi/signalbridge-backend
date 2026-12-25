import { Server } from 'socket.io';
import { verifyAuthJwt } from '../utils/crypto.js';
import { AUTH_COOKIE_NAME } from '../middleware/authenticate.js';
import { Session } from '../models/Session.js';
import { User } from '../models/User.js';
import { buildCorsOptions } from '../config/cors.js';

let ioInstance = null;

function parseCookies(cookieHeader = '') {
  const result = {};
  if (!cookieHeader) return result;
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = decodeURIComponent(part.slice(idx + 1).trim());
      result[k] = v;
    }
  }
  return result;
}

export function attachSocketServer(httpServer) {
  const corsOpts = buildCorsOptions();
  const io = new Server(httpServer, {
    cors: corsOpts,
    pingInterval: 25000,
    pingTimeout: 20000,
  });

  io.use(async (socket, next) => {
    try {
      const cookies = parseCookies(socket.handshake.headers?.cookie || '');
      const token = cookies[AUTH_COOKIE_NAME] || socket.handshake.auth?.token;
      if (!token) {
        return next(new Error('Authentication required'));
      }

      const decoded = verifyAuthJwt(token);
      if (!decoded?.sub || !decoded?.jti) {
        return next(new Error('Invalid session token'));
      }

      const session = await Session.findOne({
        jti: decoded.jti,
        userId: decoded.sub,
        revoked: false,
        expiresAt: { $gt: new Date() },
      }).lean();
      if (!session) {
        return next(new Error('Session expired or revoked'));
      }

      const user = await User.findById(decoded.sub);
      if (!user || user.accountStatus !== 'active') {
        return next(new Error('User inactive'));
      }

      socket.user = user;
      return next();
    } catch {
      return next(new Error('Socket authentication failed'));
    }
  });

  io.on('connection', async (socket) => {
    const user = socket.user;
    if (!user) return;

    const uid = user._id.toString();
    socket.join(`user:${uid}`);
    socket.join(`role:${user.role}`);
    if (user.role === 'admin') {
      socket.join('coordinators');
    }

    await User.updateOne(
      { _id: user._id },
      { $set: { connectivityStatus: 'online', lastCheckInAt: new Date() } }
    ).catch(() => {});

    socket.on('responder:heartbeat', async () => {
      await User.updateOne(
        { _id: user._id },
        { $set: { connectivityStatus: 'online', lastCheckInAt: new Date() } }
      ).catch(() => {});
    });

    socket.on('disconnect', async () => {
      await User.updateOne(
        { _id: user._id },
        { $set: { connectivityStatus: 'offline' } }
      ).catch(() => {});
    });
  });

  ioInstance = io;
  return io;
}

export function getIo() {
  return ioInstance;
}

export function emitSocketEvent(eventName, payload, { userIds = [], roles = ['admin'] } = {}) {
  if (!ioInstance) return false;
  try {
    for (const uid of userIds) {
      ioInstance.to(`user:${uid}`).emit(eventName, payload);
    }
    for (const r of roles) {
      ioInstance.to(`role:${r}`).emit(eventName, payload);
    }
    return true;
  } catch {
    return false;
  }
}

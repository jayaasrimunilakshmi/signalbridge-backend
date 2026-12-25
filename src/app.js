import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { buildCorsOptions } from './config/cors.js';
import { getAwsStatus } from './config/aws.js';
import { getEmailConfigStatus } from './services/emailService.js';
import { apiRateLimiter } from './middleware/rateLimiter.js';
import { csrfProtection } from './middleware/csrf.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';

import authRoutes from './routes/authRoutes.js';
import userRoutes from './routes/userRoutes.js';
import requestRoutes from './routes/requestRoutes.js';
import resourceRoutes from './routes/resourceRoutes.js';
import volunteerRoutes from './routes/volunteerRoutes.js';
import assignmentRoutes from './routes/assignmentRoutes.js';
import relayRoutes from './routes/relayRoutes.js';
import syncRoutes from './routes/syncRoutes.js';
import notificationRoutes from './routes/notificationRoutes.js';
import deviceRoutes from './routes/deviceRoutes.js';
import aiRoutes from './routes/aiRoutes.js';
import analyticsRoutes from './routes/analyticsRoutes.js';
import adminRoutes from './routes/adminRoutes.js';
import alertRoutes from './routes/alertRoutes.js';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.set('etag', false);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    })
  );
  app.use(cors(buildCorsOptions()));
  app.use(express.json({ limit: '8mb' }));
  app.use(express.urlencoded({ extended: true, limit: '2mb' }));
  app.use(cookieParser());
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    next();
  });
  app.use(apiRateLimiter);
  app.use(csrfProtection);

  // Health check for Render / AWS App Runner / load balancers
  app.get('/api/health', (req, res) => {
    const aws = getAwsStatus();
    const email = getEmailConfigStatus();
    res.status(200).json({
      success: true,
      service: 'signalbridge-api',
      status: 'healthy',
      timestamp: new Date().toISOString(),
      awsMode: aws.mode,
      emailProvider: email.provider,
      emailConfigured: email.configured,
    });
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/users', userRoutes);
  app.use('/api/requests', requestRoutes);
  app.use('/api/resources', resourceRoutes);
  app.use('/api/volunteers', volunteerRoutes);
  app.use('/api/assignments', assignmentRoutes);
  app.use('/api/relay', relayRoutes);
  app.use('/api/sync', syncRoutes);
  app.use('/api/notifications', notificationRoutes);
  app.use('/api/devices', deviceRoutes);
  app.use('/api/ai', aiRoutes);
  app.use('/api/analytics', analyticsRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/alerts', alertRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

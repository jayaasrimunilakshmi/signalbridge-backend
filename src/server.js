import 'dotenv/config';
import http from 'node:http';
import { connectDatabase, disconnectDatabase } from './config/database.js';
import { createApp } from './app.js';
import { attachSocketServer } from './services/socketService.js';
import { scanAndEscalateOverdueIncidents } from './services/escalationService.js';
import { getEmailConfigStatus } from './services/emailService.js';

const PORT = Number(process.env.PORT) || 5000;
const ESCALATION_SWEEP_MS = Number(process.env.ESCALATION_SWEEP_MS) || 60000;

async function start() {
  if (!process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET must be set in backend/.env before starting the server.');
  }

  await connectDatabase();
  const app = createApp();
  const server = http.createServer(app);
  attachSocketServer(server);

  const sweepTimer = setInterval(() => {
    scanAndEscalateOverdueIncidents().catch(() => {});
  }, ESCALATION_SWEEP_MS);
  if (sweepTimer.unref) sweepTimer.unref();

  server.listen(PORT, () => {
    const emailStatus = getEmailConfigStatus();
    console.log(
      `[SignalBridge API] HTTP + Socket.IO listening on port ${PORT} (${process.env.NODE_ENV || 'development'}, email=${emailStatus.provider})`
    );
    if (
      process.env.NODE_ENV === 'production' &&
      !emailStatus.configured &&
      process.env.DEMO_AUTO_VERIFY !== 'true'
    ) {
      console.warn(
        '[SignalBridge API] WARNING: Production email service is unconfigured. Set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS (Gmail App Password), and SMTP_FROM (or enable DEMO_AUTO_VERIFY=true).'
      );
    }
  });

  const shutdown = async (signal) => {
    console.log(`[SignalBridge API] Received ${signal}, shutting down gracefully...`);
    clearInterval(sweepTimer);
    server.close(async () => {
      await disconnectDatabase();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

start().catch((err) => {
  console.error('[SignalBridge API] Fatal startup error:', err.message);
  process.exit(1);
});

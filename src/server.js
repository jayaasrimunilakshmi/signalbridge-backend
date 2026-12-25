import 'dotenv/config';
import { connectDatabase, disconnectDatabase } from './config/database.js';
import { createApp } from './app.js';

const PORT = Number(process.env.PORT) || 5000;

async function start() {
  if (!process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET must be set in backend/.env before starting the server.');
  }

  await connectDatabase();
  const app = createApp();

  const server = app.listen(PORT, () => {
    console.log(`[SignalBridge API] Listening on port ${PORT} (${process.env.NODE_ENV || 'development'})`);
  });

  const shutdown = async (signal) => {
    console.log(`[SignalBridge API] Received ${signal}, shutting down gracefully...`);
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

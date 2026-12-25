import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { connectDatabase, disconnectDatabase } from '../config/database.js';
import { User } from '../models/User.js';
import { recordActivity } from '../utils/auditLogger.js';

/**
 * Secure Admin Bootstrap Script.
 * Creates the initial coordinator/administrator account without exposing admin self-registration.
 */
async function bootstrapAdmin() {
  const email = (process.env.ADMIN_BOOTSTRAP_EMAIL || '').trim().toLowerCase();
  const password = process.env.ADMIN_BOOTSTRAP_PASSWORD || '';
  const name = (process.env.ADMIN_BOOTSTRAP_NAME || 'SignalBridge Coordinator').trim();

  if (!email || !password) {
    console.error(
      'Error: ADMIN_BOOTSTRAP_EMAIL and ADMIN_BOOTSTRAP_PASSWORD must be set in environment variables.'
    );
    process.exit(1);
  }

  if (password.length < 10) {
    console.error('Error: ADMIN_BOOTSTRAP_PASSWORD must be at least 10 characters long.');
    process.exit(1);
  }

  await connectDatabase();

  try {
    const existing = await User.findOne({ email });
    if (existing) {
      if (existing.role === 'admin') {
        console.log(`[Bootstrap] Admin account already exists for ${email}. No changes made.`);
      } else {
        console.error(
          `[Bootstrap] Account ${email} already exists with role '${existing.role}'. Refusing automatic escalation.`
        );
        process.exitCode = 1;
      }
      return;
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const admin = await User.create({
      name,
      email,
      passwordHash,
      role: 'admin',
      isEmailVerified: true,
      accountStatus: 'active',
      preferredLanguage: 'en',
      volunteerStatus: 'none',
    });

    await recordActivity({
      actorId: admin._id,
      actorRole: 'admin',
      action: 'ADMIN_BOOTSTRAPPED',
      entityType: 'System',
      entityId: admin._id.toString(),
      metadata: { email: admin.email },
    });

    console.log(`[Bootstrap] Successfully created administrator account: ${admin.email}`);
  } finally {
    await disconnectDatabase();
  }
}

bootstrapAdmin().catch((err) => {
  console.error('[Bootstrap] Failed:', err.message);
  process.exit(1);
});

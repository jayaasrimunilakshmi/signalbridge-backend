import { ActivityLog } from '../models/ActivityLog.js';

export async function recordActivity({
  actorId = null,
  actorRole = 'anonymous',
  action,
  entityType,
  entityId = '',
  metadata = {},
  ipAddress = '',
}) {
  try {
    await ActivityLog.create({
      actorId: actorId || undefined,
      actorRole,
      action,
      entityType,
      entityId: String(entityId || ''),
      metadata,
      ipAddress,
      timestamp: new Date(),
    });
  } catch (err) {
    // Audit logging failures should never crash primary business flow, but must be logged
    console.error('[AuditLog] Failed to record activity:', err.message);
  }
}

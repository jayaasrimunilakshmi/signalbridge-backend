import mongoose from 'mongoose';

const activityLogSchema = new mongoose.Schema(
  {
    actorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: false,
      index: true,
    },
    actorRole: {
      type: String,
      default: 'anonymous',
    },
    action: {
      type: String,
      required: true,
      index: true,
    },
    entityType: {
      type: String,
      enum: [
        'User',
        'EmergencyRequest',
        'Resource',
        'Assignment',
        'Notification',
        'Device',
        'RelayMessage',
        'Escalation',
        'Sync',
        'Auth',
        'System',
      ],
      required: true,
      index: true,
    },
    entityId: {
      type: String,
      default: '',
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    ipAddress: {
      type: String,
      default: '',
    },
    timestamp: {
      type: Date,
      default: Date.now,
      index: true,
    },
  },
  {
    timestamps: false,
  }
);

activityLogSchema.index({ timestamp: -1 });

export const ActivityLog = mongoose.model('ActivityLog', activityLogSchema);

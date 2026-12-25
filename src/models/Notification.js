import mongoose from 'mongoose';

const notificationSchema = new mongoose.Schema(
  {
    notificationId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    recipientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    recipientRole: {
      type: String,
      enum: ['citizen', 'volunteer', 'police', 'ambulance', 'rescue', 'admin'],
      required: true,
      index: true,
    },
    incidentId: {
      type: String,
      required: true,
      index: true,
    },
    requestRef: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'EmergencyRequest',
      required: false,
      index: true,
    },
    category: {
      type: String,
      default: 'other',
    },
    priority: {
      type: String,
      enum: ['low', 'medium', 'high', 'critical'],
      default: 'medium',
      index: true,
    },
    notificationType: {
      type: String,
      enum: ['dispatch_priority', 'dispatch_support', 'escalation', 'status_update', 'acknowledgement'],
      default: 'dispatch_priority',
    },
    isBackupAlert: {
      type: Boolean,
      default: false,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 180,
    },
    message: {
      type: String,
      required: true,
      trim: true,
      maxlength: 800,
    },
    channel: {
      type: String,
      enum: ['socket', 'in_app', 'web_push', 'sns_sms', 'ble_relay'],
      default: 'in_app',
    },
    deliveryStatus: {
      type: String,
      enum: ['queued', 'sent', 'delivered', 'acknowledged', 'failed'],
      default: 'queued',
      index: true,
    },
    sentAt: {
      type: Date,
      default: Date.now,
    },
    deliveredAt: {
      type: Date,
    },
    acknowledgedAt: {
      type: Date,
    },
    acknowledgedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: true,
  }
);

notificationSchema.index({ recipientId: 1, deliveryStatus: 1, createdAt: -1 });
notificationSchema.index({ incidentId: 1, deliveryStatus: 1 });

export const Notification = mongoose.model('Notification', notificationSchema);

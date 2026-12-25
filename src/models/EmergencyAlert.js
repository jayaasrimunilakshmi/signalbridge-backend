import mongoose from 'mongoose';

const emergencyAlertSchema = new mongoose.Schema(
  {
    alertId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      minlength: 3,
      maxlength: 140,
    },
    message: {
      type: String,
      required: true,
      trim: true,
      minlength: 5,
      maxlength: 1000,
    },
    severity: {
      type: String,
      enum: ['advisory', 'warning', 'critical'],
      default: 'warning',
      index: true,
    },
    zone: {
      type: String,
      required: true,
      trim: true,
      maxlength: 160,
      index: true,
    },
    category: {
      type: String,
      enum: ['flood', 'weather', 'medical', 'shelter', 'general'],
      default: 'general',
    },
    publishedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    expiresAt: {
      type: Date,
      required: true,
      index: true,
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
    snsDelivery: {
      provider: { type: String, default: 'local-only' },
      messageId: { type: String, default: '' },
    },
  },
  {
    timestamps: true,
  }
);

emergencyAlertSchema.index({ isActive: 1, expiresAt: 1, createdAt: -1 });

export const EmergencyAlert = mongoose.model('EmergencyAlert', emergencyAlertSchema);

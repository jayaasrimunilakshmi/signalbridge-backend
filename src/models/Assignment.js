import mongoose from 'mongoose';

const assignmentSchema = new mongoose.Schema(
  {
    assignmentId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    requestId: {
      type: String,
      required: true,
      index: true,
    },
    requestRef: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'EmergencyRequest',
      required: true,
      index: true,
    },
    volunteerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    responderRole: {
      type: String,
      enum: ['volunteer', 'police', 'ambulance', 'rescue'],
      default: 'volunteer',
      index: true,
    },
    assignmentType: {
      type: String,
      enum: ['primary', 'backup'],
      default: 'primary',
      index: true,
    },
    coordinatorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: false,
    },
    assignmentStatus: {
      type: String,
      enum: [
        'assigned',
        'acknowledged',
        'accepted',
        'declined',
        'in_progress',
        'unable_to_continue',
        'escalated',
        'unconfirmed',
        'completed',
        'cancelled',
      ],
      default: 'assigned',
      index: true,
    },
    notes: {
      type: String,
      trim: true,
      maxlength: 600,
      default: '',
    },
    unableReason: {
      type: String,
      trim: true,
      maxlength: 400,
      default: '',
    },
    assignedAt: {
      type: Date,
      default: Date.now,
    },
    acknowledgedAt: {
      type: Date,
    },
    acceptedAt: {
      type: Date,
    },
    lastCheckInAt: {
      type: Date,
    },
    checkInDeadlineAt: {
      type: Date,
    },
    backupRequestedAt: {
      type: Date,
    },
    completedAt: {
      type: Date,
    },
  },
  {
    timestamps: true,
  }
);

assignmentSchema.index({ volunteerId: 1, assignmentStatus: 1, assignedAt: -1 });
assignmentSchema.index({ requestRef: 1, assignmentStatus: 1, assignmentType: 1 });

export const Assignment = mongoose.model('Assignment', assignmentSchema);

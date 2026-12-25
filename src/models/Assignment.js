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
    coordinatorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    assignmentStatus: {
      type: String,
      enum: ['assigned', 'accepted', 'declined', 'in_progress', 'completed', 'cancelled'],
      default: 'assigned',
      index: true,
    },
    notes: {
      type: String,
      trim: true,
      maxlength: 600,
      default: '',
    },
    assignedAt: {
      type: Date,
      default: Date.now,
    },
    acceptedAt: {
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
assignmentSchema.index({ requestRef: 1, assignmentStatus: 1 });

export const Assignment = mongoose.model('Assignment', assignmentSchema);

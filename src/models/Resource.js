import mongoose from 'mongoose';

const resourceSchema = new mongoose.Schema(
  {
    resourceId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    providerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    category: {
      type: String,
      enum: ['food', 'water', 'shelter', 'medical', 'rescue', 'police', 'other'],
      required: true,
      index: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 120,
    },
    quantity: {
      type: Number,
      required: true,
      min: 0,
    },
    unit: {
      type: String,
      trim: true,
      maxlength: 40,
      default: 'units',
    },
    description: {
      type: String,
      trim: true,
      maxlength: 600,
      default: '',
    },
    approximateLocation: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
      index: true,
    },
    coordinates: {
      lat: { type: Number, min: -90, max: 90 },
      lng: { type: Number, min: -180, max: 180 },
    },
    availabilityStatus: {
      type: String,
      enum: ['available', 'limited', 'depleted'],
      default: 'available',
      index: true,
    },
    verificationStatus: {
      type: String,
      enum: ['pending', 'approved', 'rejected'],
      default: 'pending',
      index: true,
    },
    approvedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    approvedAt: {
      type: Date,
    },
  },
  {
    timestamps: true,
  }
);

resourceSchema.index({ verificationStatus: 1, availabilityStatus: 1, category: 1 });

export const Resource = mongoose.model('Resource', resourceSchema);

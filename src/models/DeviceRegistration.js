import mongoose from 'mongoose';

const deviceRegistrationSchema = new mongoose.Schema(
  {
    deviceId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: false,
      index: true,
    },
    deviceAlias: {
      type: String,
      required: true,
      trim: true,
      maxlength: 60,
    },
    platform: {
      type: String,
      enum: ['web', 'android', 'shelter_gateway'],
      default: 'web',
    },
    transports: {
      type: [String],
      default: ['indexeddb'],
    },
    isShelterGateway: {
      type: Boolean,
      default: false,
      index: true,
    },
    shelterGatewayName: {
      type: String,
      trim: true,
      maxlength: 120,
      default: '',
    },
    locationLabel: {
      type: String,
      trim: true,
      maxlength: 160,
      default: '',
    },
    coordinates: {
      lat: { type: Number, min: -90, max: 90 },
      lng: { type: Number, min: -180, max: 180 },
    },
    pushSubscription: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    lastSeenAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: true,
  }
);

deviceRegistrationSchema.index({ isShelterGateway: 1, lastSeenAt: -1 });

export const DeviceRegistration = mongoose.model('DeviceRegistration', deviceRegistrationSchema);

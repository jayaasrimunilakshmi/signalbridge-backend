import mongoose from 'mongoose';

const attachmentSchema = new mongoose.Schema(
  {
    key: { type: String, required: true },
    fileName: { type: String, required: true },
    mimeType: { type: String, required: true },
    size: { type: Number, required: true },
    storageProvider: { type: String, enum: ['s3', 'local'], default: 'local' },
    uploadedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const emergencyRequestSchema = new mongoose.Schema(
  {
    requestId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: false,
      index: true,
    },
    syncedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: false,
    },
    category: {
      type: String,
      enum: ['food', 'water', 'shelter', 'medical', 'other'],
      required: true,
      index: true,
    },
    description: {
      type: String,
      required: true,
      trim: true,
      minlength: 5,
      maxlength: 1200,
    },
    approximateLocation: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 200,
      index: true,
    },
    coordinates: {
      lat: { type: Number, min: -90, max: 90 },
      lng: { type: Number, min: -180, max: 180 },
    },
    urgencySuggestion: {
      level: { type: String, enum: ['low', 'medium', 'high', 'critical'], default: 'medium' },
      confidence: { type: Number, min: 0, max: 1, default: 0 },
      categorySuggestion: { type: String, enum: ['food', 'water', 'shelter', 'medical', 'other'] },
      suggestedResources: { type: [String], default: [] },
      summary: { type: String, default: '' },
      reasoning: { type: String, default: '' },
      explanationFactors: {
        type: [{ signal: String, detail: String }],
        default: [],
        _id: false,
      },
      shortageWarning: {
        hasShortage: { type: Boolean, default: false },
        severity: { type: String, default: 'ok' },
        message: { type: String, default: '' },
      },
      potentialDuplicateIds: { type: [String], default: [] },
      provider: { type: String, default: 'rule-based-fallback' },
      generatedAt: { type: Date },
    },
    verifiedUrgency: {
      type: String,
      enum: ['unreviewed', 'low', 'medium', 'high', 'critical'],
      default: 'unreviewed',
      index: true,
    },
    status: {
      type: String,
      enum: ['pending', 'verified', 'assigned', 'in_progress', 'completed', 'cancelled', 'rejected'],
      default: 'pending',
      index: true,
    },
    offlineOrigin: {
      type: Boolean,
      default: false,
      index: true,
    },
    syncStatus: {
      type: String,
      enum: ['online_created', 'pending_sync', 'synced', 'sync_failed', 'conflict'],
      default: 'online_created',
      index: true,
    },
    offlineCreatedAt: {
      type: Date,
    },
    syncedAt: {
      type: Date,
    },
    qrPayloadVersion: {
      type: Number,
      default: 1,
    },
    relayHistory: {
      type: [
        {
          deviceAlias: { type: String, trim: true, maxlength: 40 },
          relayedAt: { type: Date },
          hopNumber: { type: Number, min: 1 },
        },
      ],
      default: [],
      _id: false,
    },
    hopCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    trustLevel: {
      type: String,
      enum: ['authenticated_user', 'unverified_qr_relay'],
      default: 'authenticated_user',
    },
    verificationNotes: {
      type: String,
      maxlength: 500,
      default: '',
    },
    verifiedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    verifiedAt: {
      type: Date,
    },
    attachments: {
      type: [attachmentSchema],
      default: [],
    },
  },
  {
    timestamps: true,
  }
);

emergencyRequestSchema.index({ status: 1, verifiedUrgency: 1, createdAt: -1 });
emergencyRequestSchema.index({ category: 1, status: 1 });
emergencyRequestSchema.index({ offlineOrigin: 1, syncStatus: 1 });
emergencyRequestSchema.index({ createdBy: 1, createdAt: -1 });

export const EmergencyRequest = mongoose.model('EmergencyRequest', emergencyRequestSchema);

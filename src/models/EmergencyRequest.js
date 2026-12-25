import mongoose from 'mongoose';
import {
  DELIVERY_STATES,
  INCIDENT_STATES,
  LEGACY_STATUSES,
} from '../utils/incidentStateMapper.js';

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

const relayEntrySchema = new mongoose.Schema(
  {
    deviceAlias: { type: String, trim: true, maxlength: 60 },
    channel: {
      type: String,
      enum: ['internet', 'local_offline', 'ble_gatt', 'wifi_direct', 'shelter_gateway', 'broadcast'],
      default: 'local_offline',
    },
    relayedAt: { type: Date, default: Date.now },
    hopNumber: { type: Number, min: 1 },
    acknowledgedByDevice: { type: Boolean, default: false },
  },
  { _id: false }
);

const acknowledgementEntrySchema = new mongoose.Schema(
  {
    actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: false },
    actorName: { type: String, default: '' },
    actorRole: { type: String, default: '' },
    action: {
      type: String,
      enum: [
        'notified',
        'received',
        'acknowledged',
        'accepted',
        'started',
        'backup_requested',
        'unavailable',
        'escalated',
        'connectivity_lost',
        'resolved_confirmed',
        'cancelled',
      ],
      required: true,
    },
    timestamp: { type: Date, default: Date.now },
    notes: { type: String, trim: true, maxlength: 400, default: '' },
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
    incidentId: {
      type: String,
      index: true,
    },
    citizenIdentifier: {
      type: String,
      trim: true,
      maxlength: 100,
      default: '',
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
      enum: ['food', 'water', 'shelter', 'medical', 'rescue', 'police', 'other'],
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
    priority: {
      type: String,
      enum: ['low', 'medium', 'high', 'critical'],
      default: 'medium',
      index: true,
    },
    urgencySuggestion: {
      level: { type: String, enum: ['low', 'medium', 'high', 'critical'], default: 'medium' },
      confidence: { type: Number, min: 0, max: 1, default: 0 },
      categorySuggestion: {
        type: String,
        enum: ['food', 'water', 'shelter', 'medical', 'rescue', 'police', 'other'],
      },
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
      enum: LEGACY_STATUSES,
      default: 'pending',
      index: true,
    },
    incidentState: {
      type: String,
      enum: INCIDENT_STATES,
      default: 'PENDING',
      index: true,
    },
    deliveryState: {
      type: String,
      enum: DELIVERY_STATES,
      default: 'SYNCED_TO_SERVER',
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
    expiresAt: {
      type: Date,
    },
    payloadVersion: {
      type: Number,
      default: 2,
    },
    relayHistory: {
      type: [relayEntrySchema],
      default: [],
    },
    acknowledgementHistory: {
      type: [acknowledgementEntrySchema],
      default: [],
    },
    hopCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    trustLevel: {
      type: String,
      enum: [
        'authenticated_user',
        'unverified_device_relay',
        'shelter_gateway_relay',
      ],
      default: 'authenticated_user',
    },
    primaryResponderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    primaryResponderRole: {
      type: String,
      enum: ['', 'volunteer', 'police', 'ambulance', 'rescue'],
      default: '',
    },
    backupResponderIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
      default: [],
    },
    responderConnectivityStatus: {
      type: String,
      enum: ['none', 'confirmed', 'unconfirmed'],
      default: 'none',
    },
    ackDeadlineAt: {
      type: Date,
      index: true,
    },
    checkInDeadlineAt: {
      type: Date,
      index: true,
    },
    escalationTimerMinutes: {
      type: Number,
      default: 10,
      min: 1,
      max: 240,
    },
    escalationCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    escalatedAt: {
      type: Date,
    },
    escalationReasons: {
      type: [String],
      default: [],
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
    resolvedConfirmedBy: {
      userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      role: { type: String, default: '' },
      confirmedAt: { type: Date },
      notes: { type: String, default: '' },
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

emergencyRequestSchema.pre('validate', function syncIdsAndPriority(next) {
  if (this.requestId && !this.incidentId) {
    this.incidentId = this.requestId;
  } else if (this.incidentId && !this.requestId) {
    this.requestId = this.incidentId;
  }
  if (!this.citizenIdentifier && this.createdBy) {
    this.citizenIdentifier = this.createdBy.toString();
  }
  if (this.verifiedUrgency && this.verifiedUrgency !== 'unreviewed') {
    this.priority = this.verifiedUrgency;
  } else if (this.urgencySuggestion?.level) {
    this.priority = this.urgencySuggestion.level;
  }
  next();
});

emergencyRequestSchema.index({ status: 1, verifiedUrgency: 1, createdAt: -1 });
emergencyRequestSchema.index({ incidentState: 1, priority: 1, createdAt: -1 });
emergencyRequestSchema.index({ category: 1, status: 1 });
emergencyRequestSchema.index({ offlineOrigin: 1, syncStatus: 1 });
emergencyRequestSchema.index({ createdBy: 1, createdAt: -1 });
emergencyRequestSchema.index({ primaryResponderId: 1, incidentState: 1 });

export const EmergencyRequest = mongoose.model('EmergencyRequest', emergencyRequestSchema);

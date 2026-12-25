import mongoose from 'mongoose';

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 100,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    phone: {
      type: String,
      trim: true,
      maxlength: 25,
      default: '',
    },
    passwordHash: {
      type: String,
      required: true,
      select: false,
    },
    role: {
      type: String,
      enum: ['citizen', 'volunteer', 'police', 'ambulance', 'rescue', 'admin'],
      default: 'citizen',
      index: true,
    },
    isEmailVerified: {
      type: Boolean,
      default: false,
      index: true,
    },
    accountStatus: {
      type: String,
      enum: ['pending_verification', 'active', 'suspended'],
      default: 'pending_verification',
      index: true,
    },
    preferredLanguage: {
      type: String,
      enum: ['en', 'ta'],
      default: 'en',
    },
    acceptedTermsAt: {
      type: Date,
      default: Date.now,
    },
    // Volunteer & Multi-Responder verification/skill metadata
    volunteerStatus: {
      type: String,
      enum: ['none', 'pending', 'verified', 'rejected'],
      default: 'none',
      index: true,
    },
    responderVerificationStatus: {
      type: String,
      enum: ['none', 'pending', 'verified', 'rejected'],
      default: 'none',
      index: true,
    },
    volunteerSkills: {
      type: [String],
      default: [],
    },
    trainingCertifications: {
      type: [String],
      default: [],
    },
    department: {
      type: String,
      trim: true,
      maxlength: 120,
      default: '',
    },
    badgeReference: {
      type: String,
      trim: true,
      maxlength: 80,
      default: '',
    },
    volunteerAvailability: {
      type: String,
      enum: ['available', 'busy', 'offline'],
      default: 'offline',
    },
    connectivityStatus: {
      type: String,
      enum: ['online', 'offline', 'unconfirmed'],
      default: 'offline',
      index: true,
    },
    lastCheckInAt: {
      type: Date,
    },
    serviceArea: {
      type: String,
      trim: true,
      maxlength: 120,
      default: '',
    },
    lastKnownCoordinates: {
      lat: { type: Number, min: -90, max: 90 },
      lng: { type: Number, min: -180, max: 180 },
    },
    locationSharedAt: {
      type: Date,
    },
    // Security & Token Management (stored as SHA-256 hashes)
    emailVerificationTokenHash: {
      type: String,
      select: false,
    },
    emailVerificationExpires: {
      type: Date,
      select: false,
    },
    passwordResetTokenHash: {
      type: String,
      select: false,
    },
    passwordResetExpires: {
      type: Date,
      select: false,
    },
    failedLoginAttempts: {
      type: Number,
      default: 0,
      select: false,
    },
    lockUntil: {
      type: Date,
      select: false,
    },
    lastLoginAt: {
      type: Date,
    },
  },
  {
    timestamps: true,
  }
);

userSchema.pre('validate', function syncResponderFields(next) {
  if (this.role === 'volunteer') {
    if (this.responderVerificationStatus === 'none' && this.volunteerStatus !== 'none') {
      this.responderVerificationStatus = this.volunteerStatus;
    } else if (this.isModified('responderVerificationStatus')) {
      this.volunteerStatus = this.responderVerificationStatus;
    } else if (this.isModified('volunteerStatus')) {
      this.responderVerificationStatus = this.volunteerStatus;
    }
  } else if (['police', 'ambulance', 'rescue'].includes(this.role)) {
    if (!this.responderVerificationStatus || this.responderVerificationStatus === 'none') {
      this.responderVerificationStatus = 'pending';
    }
  }
  next();
});

userSchema.index({ role: 1, accountStatus: 1 });
userSchema.index({ role: 1, volunteerStatus: 1, volunteerAvailability: 1 });
userSchema.index({ role: 1, responderVerificationStatus: 1, volunteerAvailability: 1 });

userSchema.methods.toSafeJSON = function toSafeJSON() {
  return {
    id: this._id.toString(),
    name: this.name,
    email: this.email,
    phone: this.phone || '',
    role: this.role,
    isEmailVerified: this.isEmailVerified,
    accountStatus: this.accountStatus,
    preferredLanguage: this.preferredLanguage,
    volunteerStatus: this.volunteerStatus,
    responderVerificationStatus: this.responderVerificationStatus,
    volunteerSkills: this.volunteerSkills || [],
    trainingCertifications: this.trainingCertifications || [],
    department: this.department || '',
    badgeReference: this.badgeReference || '',
    volunteerAvailability: this.volunteerAvailability,
    connectivityStatus: this.connectivityStatus || 'offline',
    lastCheckInAt: this.lastCheckInAt || null,
    serviceArea: this.serviceArea || '',
    lastKnownCoordinates: this.lastKnownCoordinates || null,
    locationSharedAt: this.locationSharedAt || null,
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

export const User = mongoose.model('User', userSchema);

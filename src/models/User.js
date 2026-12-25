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
      enum: ['citizen', 'volunteer', 'admin'],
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
    // Volunteer-specific fields
    volunteerStatus: {
      type: String,
      enum: ['none', 'pending', 'verified', 'rejected'],
      default: 'none',
      index: true,
    },
    volunteerSkills: {
      type: [String],
      default: [],
    },
    volunteerAvailability: {
      type: String,
      enum: ['available', 'busy', 'offline'],
      default: 'offline',
    },
    serviceArea: {
      type: String,
      trim: true,
      maxlength: 120,
      default: '',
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

userSchema.index({ role: 1, accountStatus: 1 });
userSchema.index({ role: 1, volunteerStatus: 1, volunteerAvailability: 1 });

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
    volunteerSkills: this.volunteerSkills,
    volunteerAvailability: this.volunteerAvailability,
    serviceArea: this.serviceArea,
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

export const User = mongoose.model('User', userSchema);

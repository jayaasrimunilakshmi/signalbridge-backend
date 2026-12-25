import mongoose from 'mongoose';

const relayMessageSchema = new mongoose.Schema(
  {
    messageId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    incidentId: {
      type: String,
      required: true,
      index: true,
    },
    payloadHash: {
      type: String,
      required: true,
      index: true,
    },
    originDeviceId: {
      type: String,
      default: '',
    },
    targetGatewayId: {
      type: String,
      default: '',
    },
    channel: {
      type: String,
      enum: ['internet', 'local_offline', 'ble_gatt', 'wifi_direct', 'shelter_gateway', 'broadcast'],
      default: 'local_offline',
    },
    hopHistory: {
      type: [
        {
          deviceAlias: String,
          channel: String,
          relayedAt: Date,
          hopNumber: Number,
        },
      ],
      default: [],
      _id: false,
    },
    status: {
      type: String,
      enum: ['buffered', 'relayed', 'synced', 'expired'],
      default: 'synced',
      index: true,
    },
    expiresAt: {
      type: Date,
      index: true,
    },
  },
  {
    timestamps: true,
  }
);

export const RelayMessage = mongoose.model('RelayMessage', relayMessageSchema);

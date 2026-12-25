import { DeviceRegistration } from '../models/DeviceRegistration.js';
import { User } from '../models/User.js';
import { asyncHandler } from '../utils/AppError.js';
import { recordActivity } from '../utils/auditLogger.js';

export const registerDeviceHandler = asyncHandler(async (req, res) => {
  const {
    deviceId,
    deviceAlias,
    platform = 'web',
    transports = ['indexeddb'],
    isShelterGateway = false,
    shelterGatewayName = '',
    locationLabel = '',
    coordinates,
    pushSubscription = null,
  } = req.body;

  const doc = await DeviceRegistration.findOneAndUpdate(
    { deviceId },
    {
      $set: {
        userId: req.user?._id,
        deviceAlias: String(deviceAlias || deviceId).slice(0, 60),
        platform,
        transports: Array.isArray(transports) ? transports : ['indexeddb'],
        isShelterGateway: Boolean(isShelterGateway),
        shelterGatewayName: String(shelterGatewayName || '').slice(0, 120),
        locationLabel: String(locationLabel || '').slice(0, 160),
        ...(coordinates ? { coordinates } : {}),
        ...(pushSubscription ? { pushSubscription } : {}),
        lastSeenAt: new Date(),
        isActive: true,
      },
    },
    { upsert: true, new: true }
  );

  if (req.user) {
    await User.updateOne(
      { _id: req.user._id },
      { $set: { connectivityStatus: 'online', lastCheckInAt: new Date() } }
    );
  }

  await recordActivity({
    actorId: req.user?._id,
    actorRole: req.user?.role || 'anonymous',
    action: 'DEVICE_REGISTERED',
    entityType: 'Device',
    entityId: doc.deviceId,
    metadata: { platform: doc.platform, transports: doc.transports, isShelterGateway: doc.isShelterGateway },
    ipAddress: req.ip,
  });

  res.status(200).json({
    success: true,
    data: { device: doc },
  });
});

export const listShelterGatewaysHandler = asyncHandler(async (req, res) => {
  const recentWindow = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const items = await DeviceRegistration.find({
    isActive: true,
    $or: [{ isShelterGateway: true }, { lastSeenAt: { $gte: recentWindow } }],
  })
    .select('deviceId deviceAlias platform transports isShelterGateway shelterGatewayName locationLabel lastSeenAt')
    .sort({ lastSeenAt: -1 })
    .limit(40)
    .lean();

  res.status(200).json({
    success: true,
    data: { items },
  });
});

export const responderHeartbeatHandler = asyncHandler(async (req, res) => {
  const updates = {
    connectivityStatus: 'online',
    lastCheckInAt: new Date(),
  };
  if (req.body?.coordinates) {
    updates.lastKnownCoordinates = req.body.coordinates;
    updates.locationSharedAt = new Date();
  }
  await User.updateOne({ _id: req.user._id }, { $set: updates });

  res.status(200).json({
    success: true,
    data: { checkedInAt: updates.lastCheckInAt },
  });
});

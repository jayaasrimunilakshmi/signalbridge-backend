import { v4 as uuidv4 } from 'uuid';
import { EmergencyRequest } from '../models/EmergencyRequest.js';
import { Assignment } from '../models/Assignment.js';
import { Resource } from '../models/Resource.js';
import { EmergencyAlert } from '../models/EmergencyAlert.js';
import { AppError } from '../utils/AppError.js';
import { recordActivity } from '../utils/auditLogger.js';
import { analyzeEmergencyRequest } from './aiService.js';

export async function createEmergencyRequest(input, user, ipAddress = '') {
  const requestId = input.requestId || uuidv4();

  const existing = await EmergencyRequest.findOne({ requestId });
  if (existing) {
    throw new AppError('A request with this ID already exists.', 409, 'DUPLICATE_REQUEST');
  }

  const aiSuggestion = await analyzeEmergencyRequest({
    requestId,
    category: input.category,
    description: input.description,
    approximateLocation: input.approximateLocation,
  });

  const doc = await EmergencyRequest.create({
    requestId,
    createdBy: user._id,
    syncedBy: input.offlineOrigin ? user._id : undefined,
    category: input.category,
    description: input.description,
    approximateLocation: input.approximateLocation,
    coordinates: input.coordinates,
    offlineOrigin: Boolean(input.offlineOrigin),
    syncStatus: input.offlineOrigin ? 'synced' : 'online_created',
    offlineCreatedAt: input.offlineCreatedAt ? new Date(input.offlineCreatedAt) : undefined,
    syncedAt: input.offlineOrigin ? new Date() : undefined,
    urgencySuggestion: aiSuggestion,
    verifiedUrgency: 'unreviewed',
    status: 'pending',
  });

  await recordActivity({
    actorId: user._id,
    actorRole: user.role,
    action: 'REQUEST_CREATED',
    entityType: 'EmergencyRequest',
    entityId: doc.requestId,
    metadata: { category: doc.category, offlineOrigin: doc.offlineOrigin },
    ipAddress,
  });

  return doc;
}

export async function listEmergencyRequests(query, user) {
  const filter = {};

  if (user.role === 'citizen') {
    filter.createdBy = user._id;
  } else if (user.role === 'volunteer') {
    if (user.volunteerStatus !== 'verified') {
      throw new AppError(
        'Your volunteer account must be verified by a coordinator before viewing citizen requests.',
        403,
        'VOLUNTEER_NOT_VERIFIED'
      );
    }
    filter.status = query.status === 'verified' ? 'verified' : 'verified';
  } else if (query.status) {
    filter.status = query.status;
  }

  if (query.category) filter.category = query.category;
  if (query.urgency) filter.verifiedUrgency = query.urgency;
  if (query.offlineOnly === 'true') filter.offlineOrigin = true;
  if (query.search) {
    const escaped = query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = [
      { description: { $regex: escaped, $options: 'i' } },
      { approximateLocation: { $regex: escaped, $options: 'i' } },
      { requestId: { $regex: escaped, $options: 'i' } },
    ];
  }

  const sortDirection = query.sortOrder === 'asc' ? 1 : -1;
  const sortObj = { [query.sortBy || 'createdAt']: sortDirection };
  const skip = (query.page - 1) * query.limit;

  const requestQuery = EmergencyRequest.find(filter)
    .populate('verifiedBy', 'name role')
    .sort(sortObj)
    .skip(skip)
    .limit(query.limit);

  // Do not expose citizen identity details to volunteers on general operational feeds
  if (user.role !== 'volunteer') {
    requestQuery.populate('createdBy', 'name role');
  }

  const [items, total] = await Promise.all([
    requestQuery.lean(),
    EmergencyRequest.countDocuments(filter),
  ]);

  return {
    items,
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit) || 1,
    },
  };
}

export async function getRequestById(requestId, user) {
  const query = EmergencyRequest.findOne({ requestId }).populate('verifiedBy', 'name role');
  if (user.role !== 'volunteer') {
    query.populate('createdBy', 'name role');
  }

  const reqDoc = await query;

  if (!reqDoc) {
    throw new AppError('Emergency request not found.', 404, 'REQUEST_NOT_FOUND');
  }

  if (user.role === 'citizen' && reqDoc.createdBy?._id?.toString() !== user._id.toString()) {
    throw new AppError('You do not have permission to view this request.', 403, 'FORBIDDEN');
  }

  if (user.role === 'volunteer') {
    if (user.volunteerStatus !== 'verified') {
      throw new AppError(
        'Your volunteer account must be verified by a coordinator before viewing request details.',
        403,
        'VOLUNTEER_NOT_VERIFIED'
      );
    }
    const assigned = await Assignment.exists({
      requestRef: reqDoc._id,
      volunteerId: user._id,
    });
    if (!assigned && reqDoc.status !== 'verified') {
      throw new AppError('You do not have permission to view this request.', 403, 'FORBIDDEN');
    }
  }

  return reqDoc;
}

export async function updateCitizenRequest(requestId, updates, user, ipAddress = '') {
  const reqDoc = await EmergencyRequest.findOne({ requestId });
  if (!reqDoc) {
    throw new AppError('Emergency request not found.', 404, 'REQUEST_NOT_FOUND');
  }

  if (user.role !== 'admin' && reqDoc.createdBy?.toString() !== user._id.toString()) {
    throw new AppError('You can only edit your own requests.', 403, 'FORBIDDEN');
  }

  if (!['pending', 'verified'].includes(reqDoc.status)) {
    throw new AppError(
      'Only pending or verified requests before assignment can be edited.',
      400,
      'REQUEST_NOT_EDITABLE'
    );
  }

  if (updates.category) reqDoc.category = updates.category;
  if (updates.description) reqDoc.description = updates.description;
  if (updates.approximateLocation) reqDoc.approximateLocation = updates.approximateLocation;
  if (updates.coordinates) reqDoc.coordinates = updates.coordinates;

  await reqDoc.save();

  await recordActivity({
    actorId: user._id,
    actorRole: user.role,
    action: 'REQUEST_UPDATED',
    entityType: 'EmergencyRequest',
    entityId: reqDoc.requestId,
    ipAddress,
  });

  return reqDoc;
}

export async function cancelCitizenRequest(requestId, user, ipAddress = '') {
  const reqDoc = await EmergencyRequest.findOne({ requestId });
  if (!reqDoc) {
    throw new AppError('Emergency request not found.', 404, 'REQUEST_NOT_FOUND');
  }

  if (user.role !== 'admin' && reqDoc.createdBy?.toString() !== user._id.toString()) {
    throw new AppError('You can only cancel your own requests.', 403, 'FORBIDDEN');
  }

  if (['completed', 'cancelled', 'rejected'].includes(reqDoc.status)) {
    throw new AppError('Request cannot be cancelled in its current status.', 400, 'INVALID_STATE');
  }

  reqDoc.status = 'cancelled';
  await reqDoc.save();

  await recordActivity({
    actorId: user._id,
    actorRole: user.role,
    action: 'REQUEST_CANCELLED',
    entityType: 'EmergencyRequest',
    entityId: reqDoc.requestId,
    ipAddress,
  });

  return reqDoc;
}

export async function verifyEmergencyRequest(requestId, payload, adminUser, ipAddress = '') {
  const reqDoc = await EmergencyRequest.findOne({ requestId });
  if (!reqDoc) {
    throw new AppError('Emergency request not found.', 404, 'REQUEST_NOT_FOUND');
  }

  reqDoc.status = payload.status;
  if (payload.verifiedUrgency) {
    reqDoc.verifiedUrgency = payload.verifiedUrgency;
  }
  reqDoc.verificationNotes = payload.verificationNotes || '';
  reqDoc.verifiedBy = adminUser._id;
  reqDoc.verifiedAt = new Date();
  await reqDoc.save();

  await recordActivity({
    actorId: adminUser._id,
    actorRole: adminUser.role,
    action: 'REQUEST_VERIFIED',
    entityType: 'EmergencyRequest',
    entityId: reqDoc.requestId,
    metadata: {
      status: reqDoc.status,
      verifiedUrgency: reqDoc.verifiedUrgency,
    },
    ipAddress,
  });

  return reqDoc;
}

export async function getCitizenDashboardSummary(user) {
  const now = new Date();
  const [
    totalRequests,
    pendingRequests,
    inProgressRequests,
    completedRequests,
    recentRequests,
    nearbyResources,
    activeAlerts,
  ] = await Promise.all([
    EmergencyRequest.countDocuments({ createdBy: user._id }),
    EmergencyRequest.countDocuments({ createdBy: user._id, status: 'pending' }),
    EmergencyRequest.countDocuments({
      createdBy: user._id,
      status: { $in: ['verified', 'assigned', 'in_progress'] },
    }),
    EmergencyRequest.countDocuments({ createdBy: user._id, status: 'completed' }),
    EmergencyRequest.find({ createdBy: user._id })
      .sort({ createdAt: -1 })
      .limit(6)
      .lean(),
    Resource.find({
      verificationStatus: 'approved',
      availabilityStatus: { $in: ['available', 'limited'] },
      quantity: { $gt: 0 },
    })
      .select('resourceId category title quantity unit approximateLocation availabilityStatus updatedAt')
      .sort({ updatedAt: -1 })
      .limit(6)
      .lean(),
    EmergencyAlert.find({ isActive: true, expiresAt: { $gt: now } })
      .select('alertId title message severity zone category expiresAt createdAt')
      .sort({ createdAt: -1 })
      .limit(5)
      .lean(),
  ]);

  return {
    totals: {
      totalRequests,
      pendingRequests,
      inProgressRequests,
      completedRequests,
    },
    recentRequests,
    nearbyResources,
    activeAlerts,
  };
}

import { v4 as uuidv4 } from 'uuid';
import { EmergencyRequest } from '../models/EmergencyRequest.js';
import { Assignment } from '../models/Assignment.js';
import { Resource } from '../models/Resource.js';
import { EmergencyAlert } from '../models/EmergencyAlert.js';
import { Notification } from '../models/Notification.js';
import { AppError } from '../utils/AppError.js';
import { recordActivity } from '../utils/auditLogger.js';
import { analyzeEmergencyRequest } from './aiService.js';
import { dispatchMultiResponderNotifications } from './dispatchEngine.js';
import { emitSocketEvent } from './socketService.js';
import { mapIncidentStateToLegacyStatus } from '../utils/incidentStateMapper.js';

const RESPONDER_ROLES = ['volunteer', 'police', 'ambulance', 'rescue'];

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

  const priority = input.priority || aiSuggestion?.level || 'medium';
  const now = new Date();

  const doc = await EmergencyRequest.create({
    requestId,
    incidentId: requestId,
    citizenIdentifier: input.citizenIdentifier || user._id.toString(),
    createdBy: user._id,
    syncedBy: input.offlineOrigin ? user._id : undefined,
    category: input.category,
    description: input.description,
    approximateLocation: input.approximateLocation,
    coordinates: input.coordinates,
    priority,
    offlineOrigin: Boolean(input.offlineOrigin),
    syncStatus: input.offlineOrigin ? 'synced' : 'online_created',
    deliveryState: 'SYNCED_TO_SERVER',
    offlineCreatedAt: input.offlineCreatedAt ? new Date(input.offlineCreatedAt) : undefined,
    syncedAt: input.offlineOrigin ? now : undefined,
    expiresAt: input.expiresAt ? new Date(input.expiresAt) : undefined,
    urgencySuggestion: aiSuggestion,
    verifiedUrgency: 'unreviewed',
    status: 'pending',
    incidentState: 'PENDING',
    relayHistory: input.offlineOrigin
      ? [
          {
            deviceAlias: input.citizenIdentifier || 'web-client',
            channel: 'internet',
            relayedAt: now,
            hopNumber: 1,
            acknowledgedByDevice: true,
          },
        ]
      : [],
  });

  await recordActivity({
    actorId: user._id,
    actorRole: user.role,
    action: 'REQUEST_CREATED',
    entityType: 'EmergencyRequest',
    entityId: doc.requestId,
    metadata: { category: doc.category, offlineOrigin: doc.offlineOrigin, priority },
    ipAddress,
  });

  // Trigger multi-responder notification routing without delaying creation
  await dispatchMultiResponderNotifications(doc, user, { ipAddress }).catch(() => {});

  return doc;
}

export async function listEmergencyRequests(query, user) {
  const filter = {};

  if (user.role === 'citizen') {
    filter.createdBy = user._id;
  } else if (RESPONDER_ROLES.includes(user.role)) {
    const isVerified =
      user.responderVerificationStatus === 'verified' || user.volunteerStatus === 'verified';
    if (!isVerified) {
      throw new AppError(
        'Your responder account must be verified by a coordinator before viewing citizen requests.',
        403,
        'VOLUNTEER_NOT_VERIFIED'
      );
    }

    if (user.role === 'volunteer') {
      // Verified volunteers see verified & escalated unassigned queue plus their own accepted tasks
      filter.$or = [
        { status: 'verified' },
        { incidentState: 'ESCALATED' },
        { primaryResponderId: user._id },
        { backupResponderIds: user._id },
      ];
    } else {
      // Verified official responders (police, ambulance, rescue) see open notified/verified/escalated and assigned incidents
      filter.$or = [
        { status: { $in: ['pending', 'verified'] }, incidentState: { $in: ['NOTIFIED', 'ACKNOWLEDGED', 'ESCALATED', 'PENDING'] } },
        { primaryResponderId: user._id },
        { backupResponderIds: user._id },
      ];
    }
  } else if (query.status) {
    filter.status = query.status;
  }

  if (query.incidentState) filter.incidentState = query.incidentState;
  if (query.category) filter.category = query.category;
  if (query.urgency) filter.verifiedUrgency = query.urgency;
  if (query.location) {
    const escLoc = query.location.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.approximateLocation = { $regex: escLoc, $options: 'i' };
  }
  if (query.offlineOnly === 'true') filter.offlineOrigin = true;
  if (query.search) {
    const escaped = query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const searchCond = {
      $or: [
        { description: { $regex: escaped, $options: 'i' } },
        { approximateLocation: { $regex: escaped, $options: 'i' } },
        { requestId: { $regex: escaped, $options: 'i' } },
      ],
    };
    if (filter.$or) {
      filter.$and = [{ $or: filter.$or }, searchCond];
      delete filter.$or;
    } else {
      filter.$or = searchCond.$or;
    }
  }

  const sortDirection = query.sortOrder === 'asc' ? 1 : -1;
  const sortObj = { [query.sortBy || 'createdAt']: sortDirection };
  const skip = (query.page - 1) * query.limit;

  const requestQuery = EmergencyRequest.find(filter)
    .populate('verifiedBy', 'name role')
    .populate('primaryResponderId', 'name role department volunteerAvailability connectivityStatus')
    .sort(sortObj)
    .skip(skip)
    .limit(query.limit);

  // Minimize PII exposure to general volunteers; authorized roles & admins receive relevant contact metadata
  if (user.role === 'admin' || user.role === 'citizen' || ['police', 'ambulance', 'rescue'].includes(user.role)) {
    requestQuery.populate('createdBy', 'name phone role');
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
  const query = EmergencyRequest.findOne({ requestId })
    .populate('verifiedBy', 'name role')
    .populate('primaryResponderId', 'name role department volunteerAvailability connectivityStatus');

  if (user.role === 'admin' || user.role === 'citizen' || ['police', 'ambulance', 'rescue'].includes(user.role)) {
    query.populate('createdBy', 'name phone role');
  }

  const reqDoc = await query;

  if (!reqDoc) {
    throw new AppError('Emergency request not found.', 404, 'REQUEST_NOT_FOUND');
  }

  if (user.role === 'citizen' && reqDoc.createdBy?._id?.toString() !== user._id.toString()) {
    throw new AppError('You do not have permission to view this request.', 403, 'FORBIDDEN');
  }

  if (RESPONDER_ROLES.includes(user.role)) {
    const isVerified =
      user.responderVerificationStatus === 'verified' || user.volunteerStatus === 'verified';
    if (!isVerified) {
      throw new AppError(
        'Your responder account must be verified by a coordinator before viewing request details.',
        403,
        'VOLUNTEER_NOT_VERIFIED'
      );
    }
    const assigned = await Assignment.exists({
      requestRef: reqDoc._id,
      volunteerId: user._id,
    });
    const isOpenVerified =
      reqDoc.status === 'verified' ||
      reqDoc.incidentState === 'ESCALATED' ||
      (['police', 'ambulance', 'rescue'].includes(user.role) && ['NOTIFIED', 'ACKNOWLEDGED', 'PENDING'].includes(reqDoc.incidentState));

    if (!assigned && !isOpenVerified) {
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

  const now = new Date();
  reqDoc.status = 'cancelled';
  reqDoc.incidentState = 'CANCELLED';
  reqDoc.acknowledgementHistory.push({
    actorId: user._id,
    actorName: user.name,
    actorRole: user.role,
    action: 'cancelled',
    timestamp: now,
    notes: 'Request cancelled.',
  });
  await reqDoc.save();

  await Assignment.updateMany(
    { requestRef: reqDoc._id, assignmentStatus: { $in: ['assigned', 'accepted', 'acknowledged', 'in_progress'] } },
    { $set: { assignmentStatus: 'cancelled' } }
  );

  await recordActivity({
    actorId: user._id,
    actorRole: user.role,
    action: 'REQUEST_CANCELLED',
    entityType: 'EmergencyRequest',
    entityId: reqDoc.requestId,
    ipAddress,
  });

  emitSocketEvent(
    'incident:updated',
    { requestId: reqDoc.requestId, status: reqDoc.status, incidentState: reqDoc.incidentState },
    { roles: ['admin', 'volunteer', 'police', 'ambulance', 'rescue'] }
  );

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
    reqDoc.priority = payload.verifiedUrgency;
  }
  reqDoc.verificationNotes = payload.verificationNotes || '';
  reqDoc.verifiedBy = adminUser._id;
  reqDoc.verifiedAt = new Date();

  if (payload.status === 'verified') {
    reqDoc.incidentState = reqDoc.incidentState === 'ESCALATED' ? 'ESCALATED' : 'NOTIFIED';
    reqDoc.trustLevel = 'authenticated_user';
  } else if (payload.status === 'rejected') {
    reqDoc.incidentState = 'CANCELLED';
  } else {
    reqDoc.incidentState = 'PENDING';
  }

  await reqDoc.save();

  if (payload.status === 'verified') {
    await dispatchMultiResponderNotifications(reqDoc, adminUser, { ipAddress }).catch(() => {});
  }

  await recordActivity({
    actorId: adminUser._id,
    actorRole: adminUser.role,
    action: 'REQUEST_VERIFIED',
    entityType: 'EmergencyRequest',
    entityId: reqDoc.requestId,
    metadata: {
      status: reqDoc.status,
      incidentState: reqDoc.incidentState,
      verifiedUrgency: reqDoc.verifiedUrgency,
    },
    ipAddress,
  });

  emitSocketEvent(
    'incident:updated',
    { requestId: reqDoc.requestId, status: reqDoc.status, incidentState: reqDoc.incidentState },
    {
      userIds: reqDoc.createdBy ? [reqDoc.createdBy.toString()] : [],
      roles: ['admin', 'volunteer', 'police', 'ambulance', 'rescue'],
    }
  );

  return reqDoc;
}

export async function confirmIncidentResolution(requestId, { notes = '' }, user, ipAddress = '') {
  const reqDoc = await EmergencyRequest.findOne({ requestId });
  if (!reqDoc) {
    throw new AppError('Emergency incident not found.', 404, 'REQUEST_NOT_FOUND');
  }

  const isOwner = reqDoc.createdBy && reqDoc.createdBy.toString() === user._id.toString();
  const isPrimary = reqDoc.primaryResponderId && reqDoc.primaryResponderId.toString() === user._id.toString();
  if (user.role !== 'admin' && !isOwner && !isPrimary) {
    throw new AppError('Only coordinator, assigned primary responder, or citizen owner can confirm resolution.', 403, 'FORBIDDEN');
  }

  const now = new Date();
  reqDoc.status = mapIncidentStateToLegacyStatus('RESOLVED');
  reqDoc.incidentState = 'RESOLVED';
  reqDoc.resolvedConfirmedBy = {
    userId: user._id,
    role: user.role,
    confirmedAt: now,
    notes,
  };
  reqDoc.acknowledgementHistory.push({
    actorId: user._id,
    actorName: user.name,
    actorRole: user.role,
    action: 'resolved_confirmed',
    timestamp: now,
    notes: notes || 'Resolution confirmed.',
  });
  await reqDoc.save();

  await Assignment.updateMany(
    { requestRef: reqDoc._id, assignmentStatus: { $in: ['assigned', 'accepted', 'acknowledged', 'in_progress'] } },
    { $set: { assignmentStatus: 'completed', completedAt: now } }
  );

  await recordActivity({
    actorId: user._id,
    actorRole: user.role,
    action: 'INCIDENT_RESOLUTION_CONFIRMED',
    entityType: 'EmergencyRequest',
    entityId: reqDoc.requestId,
    metadata: { notes },
    ipAddress,
  });

  emitSocketEvent(
    'incident:updated',
    { requestId: reqDoc.requestId, status: 'completed', incidentState: 'RESOLVED' },
    {
      userIds: reqDoc.createdBy ? [reqDoc.createdBy.toString()] : [],
      roles: ['admin', 'volunteer', 'police', 'ambulance', 'rescue'],
    }
  );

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
    notifications,
  ] = await Promise.all([
    EmergencyRequest.countDocuments({ createdBy: user._id }),
    EmergencyRequest.countDocuments({ createdBy: user._id, status: 'pending' }),
    EmergencyRequest.countDocuments({
      createdBy: user._id,
      status: { $in: ['verified', 'assigned', 'in_progress'] },
    }),
    EmergencyRequest.countDocuments({ createdBy: user._id, status: 'completed' }),
    EmergencyRequest.find({ createdBy: user._id })
      .populate('primaryResponderId', 'name role department')
      .sort({ createdAt: -1 })
      .limit(8)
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
    Notification.find({ recipientId: user._id })
      .sort({ createdAt: -1 })
      .limit(10)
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
    notifications,
  };
}

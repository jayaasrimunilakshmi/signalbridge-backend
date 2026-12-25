import { v4 as uuidv4 } from 'uuid';
import { EmergencyRequest } from '../models/EmergencyRequest.js';
import { Assignment } from '../models/Assignment.js';
import { User } from '../models/User.js';
import { AppError } from '../utils/AppError.js';
import { recordActivity } from '../utils/auditLogger.js';
import { emitSocketEvent } from './socketService.js';
import {
  buildResponderRoutingPlan,
  dispatchMultiResponderNotifications,
} from './dispatchEngine.js';

const DEFAULT_CHECKIN_MINUTES = Number(process.env.RESPONDER_CHECKIN_MINUTES) || 10;

function responderQualifiedForIncident(responderUser, incidentDoc) {
  if (responderUser.role !== 'volunteer') return true;
  const plan = buildResponderRoutingPlan(incidentDoc);
  if (!plan.specialistRescueRequired) return true;
  const certs = [
    ...(responderUser.trainingCertifications || []),
    ...(responderUser.volunteerSkills || []),
  ].map((s) => s.toLowerCase());
  return certs.some((c) =>
    ['rescue', 'boat', 'swift_water_rescue', 'first aid', 'emt_paramedic', 'medical', 'evacuation'].some((k) =>
      c.includes(k)
    )
  );
}

/**
 * Atomic responder acceptance: prevents race conditions / duplicate primary assignment.
 * Acceptance transitions to ACCEPTED (not RESOLVED) and sets responder check-in timer.
 */
export async function acceptIncidentAtomically({ requestId, responderUser, notes = '', ipAddress = '' }) {
  const existing = await EmergencyRequest.findOne({ requestId });
  if (!existing) {
    throw new AppError('Emergency incident not found.', 404, 'REQUEST_NOT_FOUND');
  }

  if (['completed', 'cancelled', 'rejected'].includes(existing.status)) {
    throw new AppError('Incident is already closed or cancelled.', 400, 'INVALID_REQUEST_STATE');
  }

  if (responderUser.role !== 'admin' && responderUser.responderVerificationStatus !== 'verified') {
    throw new AppError(
      'Your responder account must be verified by a coordinator before accepting incidents.',
      403,
      'RESPONDER_NOT_VERIFIED'
    );
  }

  if (!responderQualifiedForIncident(responderUser, existing)) {
    throw new AppError(
      'Safety protocol: specialist flood/rescue certification is required for high-risk hazard extraction.',
      403,
      'SPECIALIST_SKILL_REQUIRED'
    );
  }

  const now = new Date();
  const checkInDeadlineAt = new Date(
    now.getTime() + (existing.escalationTimerMinutes || DEFAULT_CHECKIN_MINUTES) * 60 * 1000
  );

  // Atomic lock: succeeds only if primaryResponderId is still unset
  const locked = await EmergencyRequest.findOneAndUpdate(
    {
      requestId,
      primaryResponderId: null,
      status: { $nin: ['completed', 'cancelled', 'rejected'] },
    },
    {
      $set: {
        primaryResponderId: responderUser._id,
        primaryResponderRole: responderUser.role === 'admin' ? 'rescue' : responderUser.role,
        status: 'assigned',
        incidentState: 'ACCEPTED',
        deliveryState: 'RECEIVED_BY_RESPONDER',
        responderConnectivityStatus: 'confirmed',
        checkInDeadlineAt,
      },
      $push: {
        acknowledgementHistory: {
          actorId: responderUser._id,
          actorName: responderUser.name,
          actorRole: responderUser.role,
          action: 'accepted',
          timestamp: now,
          notes: notes || 'Primary responder accepted assignment.',
        },
      },
    },
    { new: true }
  );

  if (!locked) {
    throw new AppError(
      'Incident already has an active primary responder assigned.',
      409,
      'ALREADY_ASSIGNED'
    );
  }

  const assignment = await Assignment.create({
    assignmentId: uuidv4(),
    requestId: locked.requestId,
    requestRef: locked._id,
    volunteerId: responderUser._id,
    responderRole: responderUser.role === 'admin' ? 'rescue' : responderUser.role,
    assignmentType: 'primary',
    assignmentStatus: 'accepted',
    notes: notes || '',
    assignedAt: now,
    acceptedAt: now,
    lastCheckInAt: now,
    checkInDeadlineAt,
  });

  await recordActivity({
    actorId: responderUser._id,
    actorRole: responderUser.role,
    action: 'INCIDENT_ACCEPTED_ATOMICALLY',
    entityType: 'Assignment',
    entityId: assignment.assignmentId,
    metadata: { requestId: locked.requestId, checkInDeadlineAt },
    ipAddress,
  });

  emitSocketEvent(
    'incident:updated',
    {
      requestId: locked.requestId,
      status: locked.status,
      incidentState: locked.incidentState,
      deliveryState: locked.deliveryState,
      primaryResponderName: responderUser.name,
      primaryResponderRole: responderUser.role,
    },
    {
      userIds: locked.createdBy ? [locked.createdBy.toString()] : [],
      roles: ['admin', 'volunteer', 'police', 'ambulance', 'rescue'],
    }
  );

  return { request: locked, assignment };
}

/**
 * Escalates an unconfirmed, declined, unavailable, or overdue incident cleanly
 * without ever losing it from active coordinator tracking or falsely marking it RESOLVED.
 */
export async function escalateIncident({
  requestId,
  reason = 'Primary responder unavailable or check-in missed',
  actorUser = null,
  markConnectivityUnconfirmed = false,
  ipAddress = '',
}) {
  const reqDoc = await EmergencyRequest.findOne({ requestId });
  if (!reqDoc) {
    throw new AppError('Emergency incident not found.', 404, 'REQUEST_NOT_FOUND');
  }

  if (['completed', 'cancelled', 'rejected'].includes(reqDoc.status)) {
    throw new AppError('Closed incidents cannot be escalated.', 400, 'INVALID_STATE');
  }

  const prevResponderId = reqDoc.primaryResponderId;

  await Assignment.updateMany(
    {
      requestRef: reqDoc._id,
      assignmentType: 'primary',
      assignmentStatus: { $in: ['assigned', 'acknowledged', 'accepted', 'in_progress'] },
    },
    {
      $set: {
        assignmentStatus: markConnectivityUnconfirmed ? 'unconfirmed' : 'escalated',
        unableReason: reason,
      },
    }
  );

  const now = new Date();
  reqDoc.status = 'verified'; // Returns cleanly to unassigned queue while staying in escalated state
  reqDoc.incidentState = 'ESCALATED';
  reqDoc.escalationCount = (reqDoc.escalationCount || 0) + 1;
  reqDoc.escalatedAt = now;
  reqDoc.escalationReasons.push(reason);
  if (markConnectivityUnconfirmed) {
    reqDoc.responderConnectivityStatus = 'unconfirmed';
  }
  reqDoc.primaryResponderId = null;
  reqDoc.primaryResponderRole = '';
  reqDoc.checkInDeadlineAt = null;
  reqDoc.acknowledgementHistory.push({
    actorId: actorUser?._id,
    actorName: actorUser?.name || 'Escalation Monitor',
    actorRole: actorUser?.role || 'system',
    action: markConnectivityUnconfirmed ? 'connectivity_lost' : 'escalated',
    timestamp: now,
    notes: reason,
  });
  await reqDoc.save();

  const excludeIds = prevResponderId ? [prevResponderId] : [];
  const dispatchSummary = await dispatchMultiResponderNotifications(reqDoc, actorUser, {
    isEscalation: true,
    excludeUserIds: excludeIds,
    ipAddress,
  });

  await recordActivity({
    actorId: actorUser?._id,
    actorRole: actorUser?.role || 'system',
    action: 'INCIDENT_ESCALATED',
    entityType: 'Escalation',
    entityId: reqDoc.requestId,
    metadata: {
      reason,
      escalationCount: reqDoc.escalationCount,
      markConnectivityUnconfirmed,
      reDispatchedCount: dispatchSummary.responderTargetsCount,
    },
    ipAddress,
  });

  emitSocketEvent(
    'incident:escalated',
    {
      requestId: reqDoc.requestId,
      incidentState: reqDoc.incidentState,
      responderConnectivityStatus: reqDoc.responderConnectivityStatus,
      escalationCount: reqDoc.escalationCount,
      reason,
    },
    {
      userIds: reqDoc.createdBy ? [reqDoc.createdBy.toString()] : [],
      roles: ['admin', 'volunteer', 'police', 'ambulance', 'rescue'],
    }
  );

  return { request: reqDoc, dispatchSummary };
}

/**
 * Automated background check for missed check-in / acknowledgement deadlines.
 */
export async function scanAndEscalateOverdueIncidents() {
  const now = new Date();
  const overdueAssigned = await EmergencyRequest.find({
    status: { $in: ['assigned', 'in_progress'] },
    primaryResponderId: { $ne: null },
    checkInDeadlineAt: { $lt: now },
  }).limit(20);

  const escalated = [];
  for (const doc of overdueAssigned) {
    try {
      const res = await escalateIncident({
        requestId: doc.requestId,
        reason: 'Responder check-in deadline expired (connectivity marked unconfirmed)',
        markConnectivityUnconfirmed: true,
      });
      escalated.push(res.request.requestId);
    } catch {
      // Continue scanning other incidents
    }
  }
  return escalated;
}

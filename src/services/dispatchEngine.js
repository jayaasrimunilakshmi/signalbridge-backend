import { v4 as uuidv4 } from 'uuid';
import { User } from '../models/User.js';
import { Notification } from '../models/Notification.js';
import { EmergencyRequest } from '../models/EmergencyRequest.js';
import { emitSocketEvent } from './socketService.js';
import { recordActivity } from '../utils/auditLogger.js';

const DEFAULT_ACK_DEADLINE_MINUTES = Number(process.env.ACK_DEADLINE_MINUTES) || 5;

function haversineDistanceKm(a, b) {
  if (
    !a ||
    !b ||
    typeof a.lat !== 'number' ||
    typeof a.lng !== 'number' ||
    typeof b.lat !== 'number' ||
    typeof b.lng !== 'number'
  ) {
    return null;
  }
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) *
      Math.cos((b.lat * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return Number((2 * R * Math.asin(Math.sqrt(s))).toFixed(2));
}

function areaTokenMatch(locA = '', locB = '') {
  const wordsA = String(locA).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  const wordsB = new Set(String(locB).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2));
  if (!wordsA.length || !wordsB.size) return false;
  return wordsA.some((w) => wordsB.has(w));
}

/**
 * Determines which responder roles and skill certifications should be notified
 * based on category, urgency signals, and operational safety constraints.
 */
export function buildResponderRoutingPlan(incident) {
  const desc = String(incident.description || '').toLowerCase();
  const priority =
    incident.verifiedUrgency && incident.verifiedUrgency !== 'unreviewed'
      ? incident.verifiedUrgency
      : incident.priority || incident.urgencySuggestion?.level || 'medium';

  const hasMedicalNeeds =
    incident.category === 'medical' ||
    /injur|bleed|unconscious|insulin|ambulance|breath|pregnant|heart|medical|மருத்துவ|இரத்தம்/.test(desc);
  const hasFloodOrTrapped =
    incident.category === 'rescue' ||
    incident.category === 'shelter' ||
    /flood|drown|boat|trapped|collapsed|evacuate|roof|வெள்ளம்|சிக்கி/.test(desc);
  const hasSecurityOrHazard =
    incident.category === 'police' ||
    /police|theft|assault|traffic|blocked road|electrocution|missing|fire/.test(desc);

  const plan = {
    priorityRoles: [],
    supportRoles: [],
    requiredVolunteerSkills: [],
    specialistRescueRequired: Boolean(hasFloodOrTrapped && ['high', 'critical'].includes(priority)),
  };

  if (incident.category === 'medical') {
    plan.priorityRoles = ['ambulance'];
    plan.supportRoles = ['volunteer', ...(hasFloodOrTrapped ? ['rescue'] : []), ...(hasSecurityOrHazard ? ['police'] : [])];
    plan.requiredVolunteerSkills = ['first aid', 'medical', 'nurse', 'paramedic', 'health'];
  } else if (incident.category === 'rescue' || hasFloodOrTrapped) {
    plan.priorityRoles = ['rescue'];
    plan.supportRoles = ['volunteer', 'police', ...(hasMedicalNeeds ? ['ambulance'] : [])];
    plan.requiredVolunteerSkills = ['rescue', 'boat', 'first aid', 'evacuation'];
  } else if (incident.category === 'police' || hasSecurityOrHazard) {
    plan.priorityRoles = ['police'];
    plan.supportRoles = ['rescue', ...(hasMedicalNeeds ? ['ambulance'] : []), 'volunteer'];
  } else {
    plan.priorityRoles = ['volunteer'];
    plan.supportRoles = ['rescue', ...(hasMedicalNeeds ? ['ambulance'] : [])];
    plan.requiredVolunteerSkills = [incident.category, 'logistics', 'supply', 'distribution'];
  }

  // Always allow coordinator escalation/oversight
  return plan;
}

function isVolunteerQualifiedForHazard(volunteer, plan) {
  if (!plan.specialistRescueRequired) return true;
  const certs = [
    ...(volunteer.trainingCertifications || []),
    ...(volunteer.volunteerSkills || []),
  ].map((s) => s.toLowerCase());
  return certs.some((c) =>
    ['rescue', 'boat', 'swift_water_rescue', 'first aid', 'emt_paramedic', 'medical', 'evacuation'].some((k) =>
      c.includes(k)
    )
  );
}

/**
 * Queries relevant, verified, active responders across Police, Ambulance, Rescue,
 * and Verified Volunteers without broadcasting indiscriminately.
 */
export async function findEligibleResponders(incident, { excludeUserIds = [] } = {}) {
  const plan = buildResponderRoutingPlan(incident);
  const allTargetRoles = Array.from(new Set([...plan.priorityRoles, ...plan.supportRoles]));

  const candidates = await User.find({
    role: { $in: allTargetRoles },
    accountStatus: 'active',
    $or: [
      { responderVerificationStatus: 'verified' },
      { volunteerStatus: 'verified' },
    ],
    _id: { $nin: excludeUserIds },
  })
    .select(
      'name role department serviceArea volunteerAvailability connectivityStatus volunteerSkills trainingCertifications lastKnownCoordinates'
    )
    .lean();

  const scored = [];
  for (const cand of candidates) {
    if (cand.role === 'volunteer' && !isVolunteerQualifiedForHazard(cand, plan)) {
      continue; // Enforce safety guard for high-risk hazards
    }

    const isPriorityRole = plan.priorityRoles.includes(cand.role);
    let rank = isPriorityRole ? 60 : 30;
    if (cand.volunteerAvailability === 'available') rank += 30;
    else if (cand.volunteerAvailability === 'busy') rank += 5;

    const distKm = haversineDistanceKm(incident.coordinates, cand.lastKnownCoordinates);
    if (distKm !== null) {
      rank += Math.max(0, 25 - distKm);
    } else if (areaTokenMatch(incident.approximateLocation, cand.serviceArea)) {
      rank += 20;
    }

    scored.push({
      user: cand,
      isPriorityRole,
      distanceKm: distKm,
      rank,
    });
  }

  return {
    plan,
    responders: scored.sort((a, b) => b.rank - a.rank),
  };
}

/**
 * Dispatches multi-responder notifications, updates incident state to NOTIFIED,
 * tracks persistent Notification records, and emits real-time Socket.IO events.
 */
export async function dispatchMultiResponderNotifications(
  incidentDoc,
  actorUser = null,
  { isEscalation = false, excludeUserIds = [], ipAddress = '' } = {}
) {
  const { plan, responders } = await findEligibleResponders(incidentDoc, { excludeUserIds });

  const coordinators = await User.find({ role: 'admin', accountStatus: 'active' })
    .select('_id role')
    .lean();

  const targets = responders.slice(0, 12);
  const now = new Date();
  const ackDeadlineAt = new Date(now.getTime() + DEFAULT_ACK_DEADLINE_MINUTES * 60 * 1000);

  const notificationDocs = [];

  for (const entry of targets) {
    const channel = entry.user.connectivityStatus === 'online' ? 'socket' : 'in_app';
    notificationDocs.push({
      notificationId: uuidv4(),
      recipientId: entry.user._id,
      recipientRole: entry.user.role,
      incidentId: incidentDoc.requestId,
      requestRef: incidentDoc._id,
      category: incidentDoc.category,
      priority: incidentDoc.priority || 'medium',
      notificationType: isEscalation
        ? 'escalation'
        : entry.isPriorityRole
        ? 'dispatch_priority'
        : 'dispatch_support',
      isBackupAlert: isEscalation || !entry.isPriorityRole,
      title: isEscalation
        ? `ESCALATED ${incidentDoc.category.toUpperCase()} Incident`
        : `${entry.isPriorityRole ? 'Priority' : 'Assistance'} ${incidentDoc.category.toUpperCase()} Request`,
      message: `${incidentDoc.approximateLocation} — ${incidentDoc.description.slice(0, 160)}`,
      channel,
      deliveryStatus: 'sent',
      sentAt: now,
      metadata: {
        distanceKm: entry.distanceKm,
        specialistRescueRequired: plan.specialistRescueRequired,
      },
    });
  }

  for (const admin of coordinators) {
    notificationDocs.push({
      notificationId: uuidv4(),
      recipientId: admin._id,
      recipientRole: 'admin',
      incidentId: incidentDoc.requestId,
      requestRef: incidentDoc._id,
      category: incidentDoc.category,
      priority: incidentDoc.priority || 'medium',
      notificationType: isEscalation ? 'escalation' : 'status_update',
      isBackupAlert: isEscalation,
      title: isEscalation
        ? `Incident Escalated (${incidentDoc.requestId.slice(0, 8)})`
        : `New ${incidentDoc.category.toUpperCase()} Incident Logged`,
      message: `${incidentDoc.approximateLocation} • Routed to ${targets.length} verified responder(s).`,
      channel: 'socket',
      deliveryStatus: 'sent',
      sentAt: now,
    });
  }

  let createdNotifications = [];
  if (notificationDocs.length > 0) {
    createdNotifications = await Notification.insertMany(notificationDocs);
  }

  if (incidentDoc.incidentState === 'PENDING' || incidentDoc.incidentState === 'NEW') {
    incidentDoc.incidentState = isEscalation ? 'ESCALATED' : 'NOTIFIED';
  }
  incidentDoc.ackDeadlineAt = ackDeadlineAt;
  incidentDoc.acknowledgementHistory.push({
    actorId: actorUser?._id,
    actorName: actorUser?.name || 'System Dispatcher',
    actorRole: actorUser?.role || 'system',
    action: isEscalation ? 'escalated' : 'notified',
    timestamp: now,
    notes: `Notified ${targets.length} verified responder(s) across ${Array.from(
      new Set(targets.map((t) => t.user.role))
    ).join(', ') || 'coordinators only (no eligible active field responders)'}. Official external 112/108 APIs inactive unless configured.`,
  });
  await incidentDoc.save();

  const recipientIds = notificationDocs.map((n) => n.recipientId.toString());
  emitSocketEvent(
    'notification:new',
    {
      incidentId: incidentDoc.requestId,
      category: incidentDoc.category,
      priority: incidentDoc.priority,
      incidentState: incidentDoc.incidentState,
      approximateLocation: incidentDoc.approximateLocation,
      notifiedCount: targets.length,
      isEscalation,
    },
    { userIds: recipientIds, roles: ['admin'] }
  );

  await recordActivity({
    actorId: actorUser?._id,
    actorRole: actorUser?.role || 'system',
    action: isEscalation ? 'ESCALATION_DISPATCHED' : 'MULTI_RESPONDER_NOTIFIED',
    entityType: 'Notification',
    entityId: incidentDoc.requestId,
    metadata: {
      notifiedResponders: targets.length,
      roles: Array.from(new Set(targets.map((t) => t.user.role))),
      ackDeadlineAt,
      externalOfficialDispatchActive: false,
    },
    ipAddress,
  });

  return {
    plan,
    notifiedCount: createdNotifications.length,
    responderTargetsCount: targets.length,
    externalOfficialIntegration: 'unconfigured (local verified responders & coordinators only)',
  };
}

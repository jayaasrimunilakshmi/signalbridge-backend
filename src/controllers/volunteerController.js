import { User } from '../models/User.js';
import { Assignment } from '../models/Assignment.js';
import { Resource } from '../models/Resource.js';
import { EmergencyRequest } from '../models/EmergencyRequest.js';
import { EmergencyAlert } from '../models/EmergencyAlert.js';
import { Notification } from '../models/Notification.js';
import { AppError, asyncHandler } from '../utils/AppError.js';
import { recordActivity } from '../utils/auditLogger.js';
import { getSmartDispatchRecommendations } from '../volunteer-dispatch/volunteerMatcher.js';

const RESPONDER_ROLES = ['volunteer', 'police', 'ambulance', 'rescue'];

export const listVolunteersAdmin = asyncHandler(async (req, res) => {
  const filter = { role: req.query.role && RESPONDER_ROLES.includes(req.query.role) ? req.query.role : { $in: RESPONDER_ROLES } };
  if (req.query.role === undefined) {
    filter.role = { $in: RESPONDER_ROLES };
  }
  if (
    req.query.volunteerStatus &&
    ['none', 'pending', 'verified', 'rejected'].includes(req.query.volunteerStatus)
  ) {
    filter.$or = [
      { volunteerStatus: req.query.volunteerStatus },
      { responderVerificationStatus: req.query.volunteerStatus },
    ];
  }

  const responders = await User.find(filter).sort({ createdAt: -1 }).lean();

  res.status(200).json({
    success: true,
    data: {
      items: responders.map((v) => ({
        id: v._id.toString(),
        name: v.name,
        email: v.email,
        phone: v.phone || '',
        role: v.role,
        department: v.department || '',
        badgeReference: v.badgeReference || '',
        isEmailVerified: v.isEmailVerified,
        accountStatus: v.accountStatus,
        volunteerStatus: v.volunteerStatus,
        responderVerificationStatus: v.responderVerificationStatus || v.volunteerStatus,
        volunteerSkills: v.volunteerSkills || [],
        trainingCertifications: v.trainingCertifications || [],
        volunteerAvailability: v.volunteerAvailability,
        connectivityStatus: v.connectivityStatus || 'offline',
        lastKnownCoordinates: v.lastKnownCoordinates || null,
        serviceArea: v.serviceArea || '',
        createdAt: v.createdAt,
      })),
    },
  });
});

export const verifyVolunteerAdmin = asyncHandler(async (req, res) => {
  const responder = await User.findOne({ _id: req.params.id, role: { $in: RESPONDER_ROLES } });
  if (!responder) {
    throw new AppError('Responder or volunteer account not found.', 404, 'VOLUNTEER_NOT_FOUND');
  }

  const nextStatus = req.body.volunteerStatus;
  if (responder.role === 'volunteer') {
    responder.volunteerStatus = nextStatus;
  }
  responder.responderVerificationStatus = nextStatus;
  await responder.save();

  await recordActivity({
    actorId: req.user._id,
    actorRole: req.user.role,
    action: 'VOLUNTEER_VERIFICATION_UPDATED',
    entityType: 'User',
    entityId: responder._id.toString(),
    metadata: { role: responder.role, verificationStatus: nextStatus },
    ipAddress: req.ip,
  });

  res.status(200).json({
    success: true,
    message: `Responder (${responder.role}) status updated to ${nextStatus}.`,
    data: { volunteer: responder.toSafeJSON() },
  });
});

export const getPublicVolunteerSummary = asyncHandler(async (req, res) => {
  const [verifiedCount, availableCount] = await Promise.all([
    User.countDocuments({
      role: { $in: RESPONDER_ROLES },
      $or: [{ volunteerStatus: 'verified' }, { responderVerificationStatus: 'verified' }],
      accountStatus: 'active',
    }),
    User.countDocuments({
      role: { $in: RESPONDER_ROLES },
      $or: [{ volunteerStatus: 'verified' }, { responderVerificationStatus: 'verified' }],
      accountStatus: 'active',
      volunteerAvailability: 'available',
    }),
  ]);

  res.status(200).json({
    success: true,
    data: {
      verifiedVolunteers: verifiedCount,
      currentlyAvailableVolunteers: availableCount,
      lastUpdatedAt: new Date().toISOString(),
    },
  });
});

export const getSmartDispatchHandler = asyncHandler(async (req, res) => {
  const data = await getSmartDispatchRecommendations(req.query.requestId || null);
  res.status(200).json({
    success: true,
    data,
  });
});

export const getVolunteerDashboardSummary = asyncHandler(async (req, res) => {
  const now = new Date();
  const isVerified =
    req.user.responderVerificationStatus === 'verified' ||
    req.user.volunteerStatus === 'verified';

  const [assignments, myResources, activeAlerts, incomingVerifiedRequests, notifications] =
    await Promise.all([
      Assignment.find({ volunteerId: req.user._id })
        .populate(
          'requestRef',
          'requestId category description approximateLocation coordinates priority status incidentState deliveryState verifiedUrgency offlineOrigin createdAt'
        )
        .populate('coordinatorId', 'name role')
        .sort({ assignedAt: -1 })
        .lean(),
      Resource.find({ providerId: req.user._id }).sort({ updatedAt: -1 }).lean(),
      EmergencyAlert.find({ isActive: true, expiresAt: { $gt: now } })
        .select('alertId title message severity zone category expiresAt')
        .sort({ createdAt: -1 })
        .limit(5)
        .lean(),
      isVerified
        ? EmergencyRequest.find({
            status: { $in: ['pending', 'verified'] },
            primaryResponderId: null,
            incidentState: { $ne: 'CANCELLED' },
          })
            .select(
              'requestId category description approximateLocation coordinates priority status incidentState verifiedUrgency escalationCount createdAt'
            )
            .sort({ createdAt: -1 })
            .limit(15)
            .lean()
        : Promise.resolve([]),
      Notification.find({ recipientId: req.user._id })
        .sort({ createdAt: -1 })
        .limit(15)
        .lean(),
    ]);

  const pendingTasks = assignments.filter((a) => a.assignmentStatus === 'assigned').length;
  const activeTasks = assignments.filter((a) =>
    ['accepted', 'acknowledged', 'in_progress'].includes(a.assignmentStatus)
  ).length;
  const completedTasks = assignments.filter((a) => a.assignmentStatus === 'completed').length;

  res.status(200).json({
    success: true,
    data: {
      totals: {
        totalAssignedTasks: assignments.length,
        pendingTasks,
        activeTasks,
        completedTasks,
        availableVerifiedRequests: incomingVerifiedRequests.length,
        resourceContributions: myResources.length,
        approvedResourceContributions: myResources.filter((r) => r.verificationStatus === 'approved').length,
        unreadNotifications: notifications.filter((n) => n.deliveryStatus !== 'acknowledged').length,
      },
      recentAssignments: assignments.slice(0, 8),
      incomingIncidents: incomingVerifiedRequests,
      taskHistory: assignments
        .filter((a) =>
          ['completed', 'declined', 'cancelled', 'unable_to_continue', 'escalated'].includes(
            a.assignmentStatus
          )
        )
        .slice(0, 8),
      myResources: myResources.slice(0, 5),
      activeAlerts,
      notifications,
    },
  });
});

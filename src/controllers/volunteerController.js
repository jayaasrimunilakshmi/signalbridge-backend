import { User } from '../models/User.js';
import { Assignment } from '../models/Assignment.js';
import { Resource } from '../models/Resource.js';
import { EmergencyRequest } from '../models/EmergencyRequest.js';
import { EmergencyAlert } from '../models/EmergencyAlert.js';
import { AppError, asyncHandler } from '../utils/AppError.js';
import { recordActivity } from '../utils/auditLogger.js';
import { getSmartDispatchRecommendations } from '../volunteer-dispatch/volunteerMatcher.js';

export const listVolunteersAdmin = asyncHandler(async (req, res) => {
  const filter = { role: 'volunteer' };
  if (
    req.query.volunteerStatus &&
    ['none', 'pending', 'verified', 'rejected'].includes(req.query.volunteerStatus)
  ) {
    filter.volunteerStatus = req.query.volunteerStatus;
  }

  const volunteers = await User.find(filter).sort({ createdAt: -1 }).lean();

  res.status(200).json({
    success: true,
    data: {
      items: volunteers.map((v) => ({
        id: v._id.toString(),
        name: v.name,
        email: v.email,
        phone: v.phone || '',
        isEmailVerified: v.isEmailVerified,
        accountStatus: v.accountStatus,
        volunteerStatus: v.volunteerStatus,
        volunteerSkills: v.volunteerSkills || [],
        volunteerAvailability: v.volunteerAvailability,
        serviceArea: v.serviceArea || '',
        createdAt: v.createdAt,
      })),
    },
  });
});

export const verifyVolunteerAdmin = asyncHandler(async (req, res) => {
  const volunteer = await User.findOne({ _id: req.params.id, role: 'volunteer' });
  if (!volunteer) {
    throw new AppError('Volunteer account not found.', 404, 'VOLUNTEER_NOT_FOUND');
  }

  volunteer.volunteerStatus = req.body.volunteerStatus;
  await volunteer.save();

  await recordActivity({
    actorId: req.user._id,
    actorRole: req.user.role,
    action: 'VOLUNTEER_VERIFICATION_UPDATED',
    entityType: 'User',
    entityId: volunteer._id.toString(),
    metadata: { volunteerStatus: volunteer.volunteerStatus },
    ipAddress: req.ip,
  });

  res.status(200).json({
    success: true,
    message: `Volunteer status updated to ${volunteer.volunteerStatus}.`,
    data: { volunteer: volunteer.toSafeJSON() },
  });
});

export const getPublicVolunteerSummary = asyncHandler(async (req, res) => {
  const [verifiedCount, availableCount] = await Promise.all([
    User.countDocuments({ role: 'volunteer', volunteerStatus: 'verified', accountStatus: 'active' }),
    User.countDocuments({
      role: 'volunteer',
      volunteerStatus: 'verified',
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
  const isVerified = req.user.volunteerStatus === 'verified';

  const [assignments, myResources, activeAlerts, availableVerifiedCount] = await Promise.all([
    Assignment.find({ volunteerId: req.user._id })
      .populate('requestRef', 'requestId category description approximateLocation status verifiedUrgency offlineOrigin createdAt')
      .populate('coordinatorId', 'name')
      .sort({ assignedAt: -1 })
      .lean(),
    Resource.find({ providerId: req.user._id })
      .sort({ updatedAt: -1 })
      .lean(),
    EmergencyAlert.find({ isActive: true, expiresAt: { $gt: now } })
      .select('alertId title message severity zone category expiresAt')
      .sort({ createdAt: -1 })
      .limit(5)
      .lean(),
    isVerified ? EmergencyRequest.countDocuments({ status: 'verified' }) : Promise.resolve(0),
  ]);

  const pendingTasks = assignments.filter((a) => a.assignmentStatus === 'assigned').length;
  const activeTasks = assignments.filter((a) =>
    ['accepted', 'in_progress'].includes(a.assignmentStatus)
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
        availableVerifiedRequests: availableVerifiedCount,
        resourceContributions: myResources.length,
        approvedResourceContributions: myResources.filter((r) => r.verificationStatus === 'approved').length,
      },
      recentAssignments: assignments.slice(0, 6),
      taskHistory: assignments
        .filter((a) => ['completed', 'declined', 'cancelled'].includes(a.assignmentStatus))
        .slice(0, 5),
      myResources: myResources.slice(0, 5),
      activeAlerts,
    },
  });
});

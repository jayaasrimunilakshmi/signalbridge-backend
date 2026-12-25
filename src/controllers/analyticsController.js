import { EmergencyRequest } from '../models/EmergencyRequest.js';
import { Resource } from '../models/Resource.js';
import { User } from '../models/User.js';
import { Assignment } from '../models/Assignment.js';
import { ActivityLog } from '../models/ActivityLog.js';
import { Notification } from '../models/Notification.js';
import { getAwsStatus } from '../config/aws.js';
import { asyncHandler } from '../utils/AppError.js';
import { generateDemandPredictions } from '../predictions/demandForecaster.js';

/**
 * Public real-time impact statistics derived strictly from actual MongoDB records.
 */
export const getPublicAnalytics = asyncHandler(async (req, res) => {
  const [
    totalRequests,
    completedRequests,
    offlineSyncedRequests,
    verifiedResources,
    verifiedVolunteers,
  ] = await Promise.all([
    EmergencyRequest.countDocuments({}),
    EmergencyRequest.countDocuments({ status: 'completed' }),
    EmergencyRequest.countDocuments({ offlineOrigin: true, syncStatus: 'synced' }),
    Resource.countDocuments({ verificationStatus: 'approved', availabilityStatus: { $ne: 'depleted' } }),
    User.countDocuments({ role: 'volunteer', volunteerStatus: 'verified', accountStatus: 'active' }),
  ]);

  res.status(200).json({
    success: true,
    data: {
      totalRequests,
      completedRequests,
      offlineSyncedRequests,
      verifiedResources,
      verifiedVolunteers,
      generatedAt: new Date().toISOString(),
    },
  });
});

export const getAdminAnalytics = asyncHandler(async (req, res) => {
  const sevenDaysAgo = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000);
  sevenDaysAgo.setUTCHours(0, 0, 0, 0);

  const [
    statusCounts,
    categoryCounts,
    urgencyCounts,
    offlineCount,
    offlineSyncedCount,
    totalUsers,
    activeVolunteers,
    verifiedVolunteers,
    pendingVolunteers,
    availableResourcesCount,
    pendingResources,
    recentRequests,
    recentLogs,
    dailySeriesRaw,
    resourcePreview,
    volunteerPerfRaw,
    escalatedCount,
    responderCountsRaw,
    notificationAckCount,
  ] = await Promise.all([
    EmergencyRequest.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    EmergencyRequest.aggregate([{ $group: { _id: '$category', count: { $sum: 1 } } }]),
    EmergencyRequest.aggregate([{ $group: { _id: '$verifiedUrgency', count: { $sum: 1 } } }]),
    EmergencyRequest.countDocuments({ offlineOrigin: true }),
    EmergencyRequest.countDocuments({ offlineOrigin: true, syncStatus: 'synced' }),
    User.countDocuments({}),
    User.countDocuments({
      role: 'volunteer',
      volunteerStatus: 'verified',
      accountStatus: 'active',
      volunteerAvailability: 'available',
    }),
    User.countDocuments({
      role: 'volunteer',
      volunteerStatus: 'verified',
      accountStatus: 'active',
    }),
    User.countDocuments({ role: 'volunteer', volunteerStatus: 'pending' }),
    Resource.countDocuments({
      verificationStatus: 'approved',
      availabilityStatus: { $in: ['available', 'limited'] },
      quantity: { $gt: 0 },
    }),
    Resource.countDocuments({ verificationStatus: 'pending' }),
    EmergencyRequest.find({})
      .select(
        'requestId incidentId category description approximateLocation coordinates status incidentState deliveryState priority verifiedUrgency urgencySuggestion offlineOrigin syncStatus hopCount escalationCount responderConnectivityStatus primaryResponderRole createdAt'
      )
      .sort({ createdAt: -1 })
      .limit(100)
      .lean(),
    ActivityLog.find({})
      .populate('actorId', 'name role')
      .sort({ timestamp: -1 })
      .limit(50)
      .lean(),
    EmergencyRequest.aggregate([
      { $match: { createdAt: { $gte: sevenDaysAgo } } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
          count: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    Resource.find({ verificationStatus: 'approved' })
      .select('resourceId title category quantity unit approximateLocation availabilityStatus')
      .sort({ updatedAt: -1 })
      .limit(6)
      .lean(),
    Assignment.aggregate([
      {
        $group: {
          _id: '$volunteerId',
          total: { $sum: 1 },
          completed: { $sum: { $cond: [{ $eq: ['$assignmentStatus', 'completed'] }, 1, 0] } },
          active: {
            $sum: {
              $cond: [{ $in: ['$assignmentStatus', ['assigned', 'accepted', 'in_progress']] }, 1, 0],
            },
          },
        },
      },
      { $sort: { completed: -1, total: -1 } },
      { $limit: 6 },
      {
        $lookup: {
          from: 'users',
          localField: '_id',
          foreignField: '_id',
          as: 'volunteer',
        },
      },
    ]),
    EmergencyRequest.countDocuments({ incidentState: 'ESCALATED' }),
    User.aggregate([
      {
        $match: {
          role: { $in: ['volunteer', 'police', 'ambulance', 'rescue'] },
          accountStatus: 'active',
          responderVerificationStatus: 'verified',
        },
      },
      { $group: { _id: '$role', count: { $sum: 1 } } },
    ]),
    Notification.countDocuments({ deliveryStatus: 'acknowledged' }),
  ]);

  const toMap = (arr) =>
    arr.reduce((acc, item) => {
      acc[item._id || 'unknown'] = item.count;
      return acc;
    }, {});

  const byStatus = toMap(statusCounts);
  const byUrgency = toMap(urgencyCounts);
  const totalRequests = Object.values(byStatus).reduce((sum, n) => sum + n, 0);

  // Fill 7-day continuous series
  const dailyMap = Object.fromEntries(dailySeriesRaw.map((d) => [d._id, d.count]));
  const emergencyActivitySeries = [];
  for (let i = 6; i >= 0; i -= 1) {
    const dt = new Date(Date.now() - i * 24 * 60 * 60 * 1000);
    const key = dt.toISOString().slice(0, 10);
    emergencyActivitySeries.push({ date: key, count: dailyMap[key] || 0 });
  }

  const aiCriticalOrHigh = recentRequests
    .filter((r) => ['critical', 'high'].includes(r.urgencySuggestion?.level))
    .slice(0, 5)
    .map((r) => ({
      requestId: r.requestId,
      category: r.category,
      approximateLocation: r.approximateLocation,
      suggestedLevel: r.urgencySuggestion?.level,
      summary: r.urgencySuggestion?.summary,
      status: r.status,
    }));

  const volunteerPerformance = volunteerPerfRaw.map((vp) => ({
    volunteerId: vp._id?.toString(),
    name: vp.volunteer?.[0]?.name || 'Volunteer',
    serviceArea: vp.volunteer?.[0]?.serviceArea || '',
    total: vp.total,
    completed: vp.completed,
    active: vp.active,
  }));

  res.status(200).json({
    success: true,
    data: {
      totals: {
        totalRequests,
        criticalRequests: byUrgency.critical || 0,
        pendingRequests: byStatus.pending || 0,
        assignedRequests: (byStatus.assigned || 0) + (byStatus.in_progress || 0),
        escalatedRequests: escalatedCount || 0,
        completedRequests: byStatus.completed || 0,
        offlineRequests: offlineCount,
        offlineSyncedRequests: offlineSyncedCount,
        totalUsers,
        activeVolunteers,
        verifiedVolunteers,
        responderBreakdown: toMap(responderCountsRaw),
        notificationsAcknowledged: notificationAckCount || 0,
        availableResources: availableResourcesCount,
        pendingVolunteers,
        pendingResources,
      },
      breakdowns: {
        byStatus,
        byCategory: toMap(categoryCounts),
        byUrgency,
      },
      emergencyActivitySeries,
      mapRequests: recentRequests,
      recentRequests: recentRequests.slice(0, 8),
      resourceAvailability: resourcePreview,
      volunteerPerformance,
      aiRecommendations: aiCriticalOrHigh,
      recentActivityLogs: recentLogs,
      awsStatus: getAwsStatus(),
    },
  });
});

export const getActivityLogsAdmin = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));

  const [items, total] = await Promise.all([
    ActivityLog.find({})
      .populate('actorId', 'name email role')
      .sort({ timestamp: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    ActivityLog.countDocuments({}),
  ]);

  res.status(200).json({
    success: true,
    data: {
      items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    },
  });
});

export const getPredictionsAdmin = asyncHandler(async (req, res) => {
  const data = await generateDemandPredictions();
  res.status(200).json({
    success: true,
    data,
  });
});

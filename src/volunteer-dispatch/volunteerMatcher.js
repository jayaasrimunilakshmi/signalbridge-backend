import { Assignment } from '../models/Assignment.js';
import { EmergencyRequest } from '../models/EmergencyRequest.js';
import { User } from '../models/User.js';

const CATEGORY_SKILL_HINTS = {
  medical: ['first aid', 'medical', 'nurse', 'doctor', 'paramedic', 'trauma', 'health'],
  water: ['water', 'logistics', 'distribution', 'supply', 'driver'],
  food: ['food', 'cooking', 'ration', 'distribution', 'supply'],
  shelter: ['shelter', 'camp', 'carpentry', 'logistics'],
  rescue: ['rescue', 'boat', 'swift_water_rescue', 'evacuation', 'first aid'],
  police: ['police', 'patrol', 'security', 'traffic', 'coordination'],
  other: ['coordination', 'communication', 'rescue', 'logistics'],
};

function areaSimilarity(areaA, areaB) {
  const a = String(areaA || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2);
  const b = new Set(
    String(areaB || '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2)
  );
  if (!a.length || !b.size) return 0;
  const matches = a.filter((w) => b.has(w)).length;
  return matches / a.length;
}

export async function getSmartDispatchRecommendations(targetRequestId = null) {
  const locationServiceConfigured = Boolean(
    process.env.AWS_LOCATION_PLACE_INDEX &&
      process.env.AWS_ACCESS_KEY_ID &&
      process.env.AWS_SECRET_ACCESS_KEY
  );

  const [openRequests, verifiedResponders, activeAssignments] = await Promise.all([
    EmergencyRequest.find({ status: { $in: ['pending', 'verified'] } })
      .sort({ createdAt: -1 })
      .limit(40)
      .lean(),
    User.find({
      role: { $in: ['volunteer', 'police', 'ambulance', 'rescue'] },
      accountStatus: 'active',
      $or: [
        { responderVerificationStatus: 'verified' },
        { volunteerStatus: 'verified' },
      ],
    })
      .select('name role department email phone volunteerSkills trainingCertifications volunteerAvailability serviceArea connectivityStatus')
      .lean(),
    Assignment.find({
      assignmentStatus: { $in: ['assigned', 'accepted', 'in_progress'] },
    })
      .select('volunteerId assignmentStatus')
      .lean(),
  ]);

  const workloadMap = {};
  for (const a of activeAssignments) {
    const vid = a.volunteerId.toString();
    workloadMap[vid] = (workloadMap[vid] || 0) + 1;
  }

  const selectedRequest =
    openRequests.find((r) => r.requestId === targetRequestId) || openRequests[0] || null;

  let recommendations = [];
  if (selectedRequest) {
    const skillHints = CATEGORY_SKILL_HINTS[selectedRequest.category] || [];

    recommendations = verifiedResponders
      .map((vol) => {
        let score = 20; // Base for verified active responder
        const reasons = [`Coordinator-verified active ${vol.role}`];

        if (vol.volunteerAvailability === 'available') {
          score += 35;
          reasons.push('Currently available for dispatch');
        } else if (vol.volunteerAvailability === 'busy') {
          score += 10;
          reasons.push('Currently marked busy');
        } else {
          reasons.push('Currently offline');
        }

        const skills = [...(vol.volunteerSkills || []), ...(vol.trainingCertifications || [])].map((s) =>
          s.toLowerCase()
        );
        const matchedSkills = skills.filter((s) =>
          skillHints.some((hint) => s.includes(hint) || hint.includes(s))
        );
        if (matchedSkills.length > 0) {
          score += 25;
          reasons.push(`Skill match: ${matchedSkills.join(', ')}`);
        }

        const areaScore = areaSimilarity(selectedRequest.approximateLocation, vol.serviceArea);
        if (areaScore > 0) {
          score += Math.round(areaScore * 25);
          reasons.push(`Service area overlaps (${vol.serviceArea})`);
        }

        const activeWorkload = workloadMap[vol._id.toString()] || 0;
        if (activeWorkload > 0) {
          score = Math.max(0, score - activeWorkload * 8);
          reasons.push(`Active workload: ${activeWorkload} task(s)`);
        } else {
          score += 5;
          reasons.push('Zero active tasks (ready immediately)');
        }

        return {
          volunteerId: vol._id.toString(),
          name: vol.name,
          role: vol.role,
          department: vol.department || '',
          availability: vol.volunteerAvailability,
          connectivityStatus: vol.connectivityStatus || 'offline',
          serviceArea: vol.serviceArea || 'General Zone',
          skills: vol.volunteerSkills || [],
          trainingCertifications: vol.trainingCertifications || [],
          activeWorkload,
          estimatedDistanceKm: null, // Populated only when Amazon Location / coordinates are configured
          score,
          reasons,
        };
      })
      .sort((a, b) => b.score - a.score);
  }

  return {
    routingEngine: locationServiceConfigured
      ? 'amazon-location-service'
      : 'local-area-workload-matcher (Amazon Location Service not configured)',
    coordinatorApprovalRequired: true,
    openRequests,
    selectedRequest,
    recommendations,
  };
}

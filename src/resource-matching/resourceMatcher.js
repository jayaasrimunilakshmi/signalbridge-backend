import { EmergencyRequest } from '../models/EmergencyRequest.js';
import { Resource } from '../models/Resource.js';

function haversineKm(a, b) {
  if (
    typeof a?.lat !== 'number' ||
    typeof a?.lng !== 'number' ||
    typeof b?.lat !== 'number' ||
    typeof b?.lng !== 'number'
  ) {
    return null;
  }
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Number((2 * R * Math.asin(Math.sqrt(h))).toFixed(2));
}

function locationOverlapScore(locA, locB) {
  const tokA = String(locA || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2);
  const tokB = new Set(
    String(locB || '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2)
  );
  if (!tokA.length || !tokB.size) return 0;
  const hits = tokA.filter((t) => tokB.has(t)).length;
  return hits / tokA.length;
}

export function scoreResourceForRequest(reqDoc, resDoc) {
  let score = 0;
  const reasons = [];

  if (resDoc.verificationStatus !== 'approved') {
    return { score: 0, reasons: ['Resource is not coordinator-approved.'], estimatedDistanceKm: null };
  }
  if (resDoc.availabilityStatus === 'depleted' || resDoc.quantity <= 0) {
    return { score: 0, reasons: ['Resource is depleted / out of stock.'], estimatedDistanceKm: null };
  }

  if (resDoc.category === reqDoc.category) {
    score += 45;
    reasons.push(`Exact category match (${resDoc.category})`);
  }

  if (resDoc.availabilityStatus === 'available') {
    score += 20;
    reasons.push(`Available stock (${resDoc.quantity} ${resDoc.unit})`);
  } else if (resDoc.availabilityStatus === 'limited') {
    score += 8;
    reasons.push(`Limited stock remaining (${resDoc.quantity} ${resDoc.unit})`);
  }

  const distKm = haversineKm(reqDoc.coordinates, resDoc.coordinates);
  if (distKm !== null) {
    const geoPoints = Math.max(0, Math.round(30 - Math.min(30, distKm * 1.5)));
    score += geoPoints;
    reasons.push(`Approx. ${distKm} km away`);
  } else {
    const overlap = locationOverlapScore(reqDoc.approximateLocation, resDoc.approximateLocation);
    if (overlap > 0) {
      const textPoints = Math.round(overlap * 28);
      score += textPoints;
      reasons.push(`Area keyword match (${resDoc.approximateLocation})`);
    }
  }

  if (['critical', 'high'].includes(reqDoc.verifiedUrgency) && resDoc.availabilityStatus === 'available') {
    score += 5;
    reasons.push('Prioritized for high-urgency request');
  }

  return { score, reasons, estimatedDistanceKm: distKm };
}

export async function getResourceIntelligence() {
  const [openRequests, allResources] = await Promise.all([
    EmergencyRequest.find({ status: { $in: ['pending', 'verified', 'assigned', 'in_progress'] } })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean(),
    Resource.find({}).populate('providerId', 'name role').sort({ updatedAt: -1 }).lean(),
  ]);

  const approved = allResources.filter((r) => r.verificationStatus === 'approved');
  const availableResources = approved.filter(
    (r) => r.availabilityStatus === 'available' && r.quantity > 10
  );
  const lowStockResources = approved.filter(
    (r) =>
      r.quantity > 0 &&
      (r.availabilityStatus === 'limited' || (r.availabilityStatus === 'available' && r.quantity <= 10))
  );
  const unavailableResources = allResources.filter(
    (r) => r.availabilityStatus === 'depleted' || r.quantity <= 0 || r.verificationStatus === 'rejected'
  );

  // Demand by category & area
  const demandByAreaCategory = {};
  for (const req of openRequests) {
    const areaKey = String(req.approximateLocation || 'Unspecified').trim();
    const key = `${areaKey}::${req.category}`;
    if (!demandByAreaCategory[key]) {
      demandByAreaCategory[key] = {
        area: areaKey,
        category: req.category,
        requestCount: 0,
      };
    }
    demandByAreaCategory[key].requestCount += 1;
  }

  const areaShortages = Object.values(demandByAreaCategory)
    .map((demand) => {
      const matchingSupply = approved.filter(
        (r) =>
          r.category === demand.category &&
          r.availabilityStatus !== 'depleted' &&
          r.quantity > 0 &&
          locationOverlapScore(demand.area, r.approximateLocation) > 0
      );
      const localUnits = matchingSupply.reduce((sum, r) => sum + (r.quantity || 0), 0);
      return {
        ...demand,
        localVerifiedUnits: localUnits,
        shortageDetected: localUnits === 0 || localUnits < demand.requestCount * 3,
      };
    })
    .filter((item) => item.shortageDetected)
    .sort((a, b) => b.requestCount - a.requestCount);

  // Generate request-to-resource matches
  const requestMatches = openRequests.slice(0, 15).map((req) => {
    const ranked = approved
      .map((res) => ({
        resource: res,
        ...scoreResourceForRequest(req, res),
      }))
      .filter((m) => m.score >= 30 && m.resource.category === req.category)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);

    return {
      requestId: req.requestId,
      category: req.category,
      approximateLocation: req.approximateLocation,
      status: req.status,
      verifiedUrgency: req.verifiedUrgency,
      recommendations: ranked,
    };
  });

  return {
    inventorySummary: {
      totalResources: allResources.length,
      availableCount: availableResources.length,
      lowStockCount: lowStockResources.length,
      unavailableCount: unavailableResources.length,
      openDemandCount: openRequests.length,
    },
    availableResources,
    lowStockResources,
    unavailableResources,
    areaDemand: Object.values(demandByAreaCategory).sort((a, b) => b.requestCount - a.requestCount),
    areaShortages,
    requestMatches,
  };
}

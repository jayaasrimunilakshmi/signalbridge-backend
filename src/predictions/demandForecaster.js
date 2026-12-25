import { EmergencyRequest } from '../models/EmergencyRequest.js';
import { Resource } from '../models/Resource.js';

const CATEGORIES = ['food', 'water', 'shelter', 'medical', 'other'];

/**
 * Transparent statistical demand forecasting using historical EmergencyRequest windows.
 * Never fabricates guaranteed predictions; exposes sample counts and statistical limitations.
 */
export async function generateDemandPredictions() {
  const now = new Date();
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const fourteenDaysAgo = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);

  const [historicalRequests, approvedResources] = await Promise.all([
    EmergencyRequest.find({
      createdAt: { $gte: thirtyDaysAgo },
      status: { $ne: 'cancelled' },
    })
      .select('category approximateLocation status createdAt')
      .lean(),
    Resource.find({
      verificationStatus: 'approved',
      availabilityStatus: { $in: ['available', 'limited'] },
      quantity: { $gt: 0 },
    })
      .select('category quantity approximateLocation')
      .lean(),
  ]);

  const categoryTrends = CATEGORIES.map((cat) => {
    const catItems = historicalRequests.filter((r) => r.category === cat);
    const recent7d = catItems.filter((r) => new Date(r.createdAt) >= sevenDaysAgo).length;
    const prior7d = catItems.filter(
      (r) => new Date(r.createdAt) >= fourteenDaysAgo && new Date(r.createdAt) < sevenDaysAgo
    ).length;

    const avgWeekly30d = catItems.length / 4.28;
    // Weighted statistical projection: 65% recent 7d + 35% 30d weekly average
    const estimatedNext7d = Math.round(recent7d * 0.65 + avgWeekly30d * 0.35);
    const growthPct =
      prior7d > 0
        ? Math.round(((recent7d - prior7d) / prior7d) * 100)
        : recent7d > 0
        ? 100
        : 0;

    const verifiedStockUnits = approvedResources
      .filter((r) => r.category === cat)
      .reduce((sum, r) => sum + (r.quantity || 0), 0);

    const projectedShortage = estimatedNext7d > 0 && verifiedStockUnits < estimatedNext7d * 3;

    return {
      category: cat,
      total30d: catItems.length,
      recent7d,
      prior7d,
      growthPct,
      estimatedNext7d,
      verifiedStockUnits,
      projectedShortage,
    };
  });

  // Area hotspots in recent 7 days
  const areaCounts = {};
  for (const r of historicalRequests) {
    if (new Date(r.createdAt) < sevenDaysAgo) continue;
    const area = String(r.approximateLocation || 'Unspecified').trim();
    if (!areaCounts[area]) {
      areaCounts[area] = { area, total: 0, categories: {} };
    }
    areaCounts[area].total += 1;
    areaCounts[area].categories[r.category] = (areaCounts[area].categories[r.category] || 0) + 1;
  }

  const areaHotspots = Object.values(areaCounts)
    .map((entry) => {
      const topCat = Object.entries(entry.categories).sort((a, b) => b[1] - a[1])[0]?.[0] || 'other';
      return {
        area: entry.area,
        recentRequests7d: entry.total,
        topCategory: topCat,
        recommendation: `Verify ${topCat} supply reserves and volunteer coverage near ${entry.area}.`,
      };
    })
    .sort((a, b) => b.recentRequests7d - a.recentRequests7d)
    .slice(0, 8);

  const recommendations = categoryTrends
    .filter((c) => c.projectedShortage || c.growthPct >= 25)
    .map((c) =>
      c.projectedShortage
        ? `Projected ${c.category} demand (${c.estimatedNext7d} requests/7d) exceeds comfortable verified buffer (${c.verifiedStockUnits} units). Restock or approve new ${c.category} listings.`
        : `${c.category} requests increased ${c.growthPct}% week-over-week (${c.recent7d} in last 7 days). Monitor supply levels.`
    );

  return {
    dataWindow: {
      startDate: thirtyDaysAgo.toISOString(),
      endDate: now.toISOString(),
      daysAnalyzed: 30,
      sampleSize: historicalRequests.length,
    },
    limitations:
      'Forecasts use transparent weighted moving averages over historical platform requests. Estimates are advisory only and cannot predict sudden weather or infrastructure shocks.',
    categoryTrends,
    areaHotspots,
    recommendations,
  };
}

import { EmergencyRequest } from '../models/EmergencyRequest.js';
import { asyncHandler } from '../utils/AppError.js';
import { analyzeEmergencyRequest, getAiIntelligenceOverview } from '../services/aiService.js';
import { recordActivity } from '../utils/auditLogger.js';

export const analyzeRequestHandler = asyncHandler(async (req, res) => {
  const analysis = await analyzeEmergencyRequest(req.body);

  if (req.body.requestId) {
    await EmergencyRequest.updateOne(
      { requestId: req.body.requestId },
      { $set: { urgencySuggestion: analysis } }
    );
  }

  await recordActivity({
    actorId: req.user._id,
    actorRole: req.user.role,
    action: 'AI_ANALYSIS_RUN',
    entityType: 'EmergencyRequest',
    entityId: req.body.requestId || 'ad-hoc',
    metadata: {
      provider: analysis.provider,
      suggestedLevel: analysis.level,
      duplicateCount: analysis.potentialDuplicates.length,
    },
    ipAddress: req.ip,
  });

  res.status(200).json({
    success: true,
    data: { analysis },
  });
});

export const getAiOverviewHandler = asyncHandler(async (req, res) => {
  const overview = await getAiIntelligenceOverview();
  res.status(200).json({
    success: true,
    data: overview,
  });
});

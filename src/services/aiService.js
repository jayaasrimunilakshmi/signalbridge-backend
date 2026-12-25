import { ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { getAwsStatus, getBedrockClient } from '../config/aws.js';
import { EmergencyRequest } from '../models/EmergencyRequest.js';
import { Resource } from '../models/Resource.js';

const URGENCY_RULES = [
  {
    level: 'critical',
    keywords: [
      'மயக்கம்', 'இரத்தம்', 'மூச்சு', 'சிக்கி', 'கர்ப்பிணி', 'குழந்தை பிறப்பு', 'அவசரம்',
      'unconscious',
      'bleeding',
      'heart',
      'breathing',
      'trapped',
      'drowning',
      'pregnant',
      'infant',
      'insulin',
      'collapsed',
      'electrocution',
      'severe injury',
      'emergency',
      'urgent',
      'life threatening',
      'dialysis',
      'critical',
    ],
  },
  {
    level: 'high',
    keywords: [
      'வெள்ளம்', 'தண்ணீர் இல்லை', 'உணவு இல்லை', 'முதியவர்', 'குழந்தைகள்', 'காயம்', 'மருந்து',
      'stranded',
      'flooded',
      'no water',
      'no food',
      'elderly',
      'children',
      'medicine',
      'roof',
      'evacuate',
      'injured',
      'power out',
      'contaminated',
      'shelter needed',
      'days without',
    ],
  },
  {
    level: 'medium',
    keywords: [
      'குடிநீர்', 'உணவு', 'பால்', 'போர்வை',
      'supplies',
      'blankets',
      'drinking water',
      'ration',
      'milk',
      'first aid',
      'torch',
      'battery',
      'tarpaulin',
      'sanitation',
    ],
  },
];

const CATEGORY_KEYWORDS = {
  medical: ['மருத்துவ', 'மருந்து', 'காயம்', 'காய்ச்சல்', 
    'medical',
    'doctor',
    'medicine',
    'insulin',
    'bleeding',
    'injured',
    'injury',
    'hospital',
    'fever',
    'ambulance',
    'dialysis',
    'first aid',
    'pregnant',
    'asthma',
  ],
  water: ['தண்ணீர்', 'குடிநீர்', 'water', 'drinking', 'dehydration', 'purifier', 'tanker', 'thirsty', 'clean water'],
  food: ['உணவு', 'சாப்பாடு', 'பால்', 'அரிசி', 'food', 'rice', 'milk', 'baby formula', 'hungry', 'ration', 'meal', 'bread', 'biscuits'],
  shelter: ['தங்குமிடம்', 'வீடு', 'கூரை', 'shelter', 'tent', 'blanket', 'camp', 'tarpaulin'],
  rescue: [
    'வெள்ளம்',
    'சிக்கி',
    'படகு',
    'மீட்பு',
    'flooded',
    'flood',
    'trapped',
    'drowning',
    'boat',
    'evacuate',
    'landslide',
    'collapse',
    'roof',
  ],
  police: ['காவல்', 'பாதுகாப்பு', 'police', 'assault', 'accident', 'traffic', 'missing', 'hazard', 'theft'],
};

const RESOURCE_RECOMMENDATIONS = {
  medical: ['First Aid Kit', 'Emergency Medical Team', 'Essential Medicines'],
  water: ['Clean Drinking Water', 'Water Purification Tablets'],
  food: ['Dry Rations / Ready Meals', 'Infant Nutrition Pack'],
  shelter: ['Temporary Relief Shelter', 'Blankets & Dry Bedding'],
  rescue: ['Trained Flood Rescue Team', 'Rescue Boat / Evacuation Gear', 'Cordoned Safety Perimeter'],
  police: ['Law Enforcement Patrol Dispatch', 'Zone Safety Clearance', 'Traffic Rerouting'],
  other: ['Flashlights & Power Bank', 'Hygiene & Sanitation Kit', 'Volunteer Assessment'],
};

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2);
}

function jaccardSimilarity(tokensA, tokensB) {
  if (!tokensA.length || !tokensB.length) return 0;
  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) intersection += 1;
  }
  const union = new Set([...setA, ...setB]).size;
  return union === 0 ? 0 : intersection / union;
}

/**
 * Deterministic, explainable rule-based emergency request analyzer.
 * Always produces advisory suggestions requiring coordinator review.
 */
function runRuleBasedClassifier({ description, category, approximateLocation }) {
  const normalized = String(description || '').toLowerCase();
  const explanationFactors = [];

  let detectedCategory = category || 'other';
  let bestCatScore = 0;
  let matchedCatWords = [];
  for (const [cat, words] of Object.entries(CATEGORY_KEYWORDS)) {
    const hits = words.filter((w) => normalized.includes(w));
    if (hits.length > bestCatScore) {
      bestCatScore = hits.length;
      detectedCategory = cat;
      matchedCatWords = hits;
    }
  }

  if (matchedCatWords.length > 0) {
    explanationFactors.push({
      signal: 'Category Keyword Match',
      detail: `Matched ${detectedCategory} indicators: ${matchedCatWords.slice(0, 4).join(', ')}`,
    });
  }

  let level = 'low';
  const matchedSignals = [];
  for (const rule of URGENCY_RULES) {
    const hits = rule.keywords.filter((kw) => normalized.includes(kw));
    if (hits.length > 0) {
      level = rule.level;
      matchedSignals.push(...hits);
      explanationFactors.push({
        signal: `${rule.level.toUpperCase()} Risk Indicator`,
        detail: `Detected urgency phrase(s): ${hits.slice(0, 4).join(', ')}`,
      });
      break;
    }
  }

  if (level === 'low' && ['medical', 'rescue', 'police', 'water'].includes(detectedCategory)) {
    level = 'medium';
    explanationFactors.push({
      signal: 'Category Baseline Escalation',
      detail: `${detectedCategory} requests default to at least MEDIUM urgency until verified.`,
    });
  }

  const headcountMatch = normalized.match(/\b(\d+)\s+(people|members|persons|families|children|elderly)\b/);
  if (headcountMatch) {
    const count = Number(headcountMatch[1]);
    explanationFactors.push({
      signal: 'Group Size Context',
      detail: `Mentions ${count} ${headcountMatch[2]} needing support.`,
    });
    if (count >= 10 && level === 'medium') {
      level = 'high';
    }
  }

  if (explanationFactors.length === 0) {
    explanationFactors.push({
      signal: 'Baseline Classification',
      detail: 'No acute risk keywords detected; classified using reported category.',
    });
  }

  const confidence = matchedSignals.length >= 2 ? 0.86 : matchedSignals.length === 1 ? 0.74 : 0.56;
  const cleanSummary = `${level.toUpperCase()} priority ${detectedCategory} suggestion near ${
    approximateLocation || 'unspecified area'
  }: "${String(description).trim().slice(0, 140)}${description.length > 140 ? '...' : ''}"`;

  const reasoning =
    matchedSignals.length > 0
      ? `Rule-based advisory matched urgency indicators (${matchedSignals.slice(0, 4).join(', ')}). Requires coordinator verification.`
      : `Rule-based advisory classified by category (${detectedCategory}). Requires coordinator verification.`;

  return {
    level,
    confidence,
    categorySuggestion: detectedCategory,
    suggestedResources: RESOURCE_RECOMMENDATIONS[detectedCategory] || RESOURCE_RECOMMENDATIONS.other,
    summary: cleanSummary,
    reasoning,
    explanationFactors,
    provider: 'rule-based-fallback',
  };
}

/**
 * Invokes Amazon Bedrock (Converse API) or OpenAI when explicitly configured.
 * Never fabricates external AI calls; falls back transparently to rule-based-fallback.
 */
async function tryExternalAiProvider({ description, category, approximateLocation }) {
  const provider = (process.env.AI_PROVIDER || 'fallback').toLowerCase();

  if (provider === 'bedrock') {
    const bedrockClient = getBedrockClient();
    const awsStatus = getAwsStatus();
    if (bedrockClient && awsStatus.bedrockConfigured) {
      try {
        const prompt = [
          'You are an emergency triage assistant. Return ONLY valid JSON with keys:',
          'level (low|medium|high|critical), categorySuggestion (food|water|shelter|medical|other),',
          'suggestedResources (string array max 3), summary (1 short sentence), reasoning (1 short sentence),',
          'confidence (number 0..1), explanationFactors (array of {signal, detail}).',
          `Category hint: ${category || 'unknown'}`,
          `Location: ${approximateLocation || 'unknown'}`,
          `Description: ${description}`,
        ].join('\n');

        const cmd = new ConverseCommand({
          modelId: awsStatus.bedrockModelId,
          messages: [{ role: 'user', content: [{ text: prompt }] }],
          inferenceConfig: { maxTokens: 400, temperature: 0.1 },
        });
        const resp = await bedrockClient.send(cmd);
        const text = resp?.output?.message?.content?.[0]?.text || '';
        const jsonMatch = text.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0]);
          return {
            level: ['low', 'medium', 'high', 'critical'].includes(parsed.level)
              ? parsed.level
              : 'medium',
            confidence: Number(parsed.confidence) || 0.82,
            categorySuggestion: ['food', 'water', 'shelter', 'medical', 'other'].includes(
              parsed.categorySuggestion
            )
              ? parsed.categorySuggestion
              : category || 'other',
            suggestedResources: Array.isArray(parsed.suggestedResources)
              ? parsed.suggestedResources.slice(0, 4)
              : RESOURCE_RECOMMENDATIONS.other,
            summary: String(parsed.summary || '').slice(0, 260),
            reasoning: `${String(parsed.reasoning || 'Bedrock AI triage suggestion.')} (Advisory only — coordinator review required.)`,
            explanationFactors: Array.isArray(parsed.explanationFactors)
              ? parsed.explanationFactors.slice(0, 5)
              : [],
            provider: 'aws-bedrock',
          };
        }
      } catch (err) {
        console.warn('[AI:Bedrock] Unavailable, falling back to rule-based engine:', err.message);
      }
    }
  }

  const apiKey = process.env.AI_API_KEY;
  if (apiKey && provider === 'openai') {
    try {
      const resp = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: process.env.AI_MODEL || 'gpt-4o-mini',
          temperature: 0.1,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'system',
              content:
                'You are an emergency triage assistant. Return ONLY valid JSON with keys: level (low|medium|high|critical), categorySuggestion (food|water|shelter|medical|other), suggestedResources (string array max 3), summary (1 short sentence), reasoning (1 short sentence), confidence (0..1).',
            },
            {
              role: 'user',
              content: `Category hint: ${category || 'unknown'}\nLocation: ${approximateLocation || 'unknown'}\nDescription: ${description}`,
            },
          ],
        }),
        signal: AbortSignal.timeout(7000),
      });
      if (resp.ok) {
        const data = await resp.json();
        const parsed = JSON.parse(data?.choices?.[0]?.message?.content || '{}');
        if (parsed?.level && parsed?.categorySuggestion) {
          return {
            level: ['low', 'medium', 'high', 'critical'].includes(parsed.level)
              ? parsed.level
              : 'medium',
            confidence: Number(parsed.confidence) || 0.8,
            categorySuggestion: ['food', 'water', 'shelter', 'medical', 'other'].includes(
              parsed.categorySuggestion
            )
              ? parsed.categorySuggestion
              : category || 'other',
            suggestedResources: Array.isArray(parsed.suggestedResources)
              ? parsed.suggestedResources.slice(0, 4)
              : RESOURCE_RECOMMENDATIONS.other,
            summary: String(parsed.summary || '').slice(0, 260),
            reasoning: `${String(parsed.reasoning || 'AI triage suggestion.')} (Advisory only — coordinator review required.)`,
            explanationFactors: [{ signal: 'LLM Triage Model', detail: 'Analyzed description semantics.' }],
            provider: 'openai',
          };
        }
      }
    } catch (err) {
      console.warn('[AI:OpenAI] Unavailable, falling back to rule-based engine:', err.message);
    }
  }

  return null;
}

export async function findPotentialDuplicates({
  requestId = null,
  category,
  description,
  approximateLocation,
}) {
  const since = new Date(Date.now() - 48 * 60 * 60 * 1000);
  const recent = await EmergencyRequest.find({
    createdAt: { $gte: since },
    status: { $nin: ['cancelled', 'rejected', 'completed'] },
    ...(requestId ? { requestId: { $ne: requestId } } : {}),
  })
    .select('requestId category description approximateLocation status createdAt')
    .sort({ createdAt: -1 })
    .limit(60)
    .lean();

  const descTokens = tokenize(description);
  const locTokens = tokenize(approximateLocation);

  const matches = [];
  for (const item of recent) {
    const descSim = jaccardSimilarity(descTokens, tokenize(item.description));
    const locSim = jaccardSimilarity(locTokens, tokenize(item.approximateLocation));
    const sameCatBonus = category && item.category === category ? 0.15 : 0;
    const score = descSim * 0.55 + locSim * 0.3 + sameCatBonus;

    if (score >= 0.48) {
      matches.push({
        requestId: item.requestId,
        category: item.category,
        approximateLocation: item.approximateLocation,
        status: item.status,
        similarityScore: Number(score.toFixed(2)),
        createdAt: item.createdAt,
      });
    }
  }

  return matches.sort((a, b) => b.similarityScore - a.similarityScore).slice(0, 5);
}

export async function checkCategoryShortage(category) {
  const approvedSupplies = await Resource.find({
    category,
    verificationStatus: 'approved',
    availabilityStatus: { $in: ['available', 'limited'] },
    quantity: { $gt: 0 },
  })
    .select('quantity availabilityStatus approximateLocation')
    .lean();

  const totalUnits = approvedSupplies.reduce((sum, r) => sum + (r.quantity || 0), 0);
  const openDemand = await EmergencyRequest.countDocuments({
    category,
    status: { $in: ['pending', 'verified', 'assigned', 'in_progress'] },
  });

  if (approvedSupplies.length === 0) {
    return {
      hasShortage: true,
      severity: 'critical',
      message: `No verified ${category} supplies currently available for ${openDemand} open request(s).`,
    };
  }
  if (totalUnits < openDemand * 5 || approvedSupplies.every((s) => s.availabilityStatus === 'limited')) {
    return {
      hasShortage: true,
      severity: 'warning',
      message: `Limited ${category} inventory (${totalUnits} units across ${approvedSupplies.length} verified listing(s)) vs ${openDemand} open request(s).`,
    };
  }
  return {
    hasShortage: false,
    severity: 'ok',
    message: `${approvedSupplies.length} verified ${category} source(s) (${totalUnits} units) available.`,
  };
}

export async function analyzeEmergencyRequest({
  requestId = null,
  category,
  description,
  approximateLocation,
}) {
  const externalResult = await tryExternalAiProvider({
    description,
    category,
    approximateLocation,
  });

  const base =
    externalResult ||
    runRuleBasedClassifier({
      description,
      category,
      approximateLocation,
    });

  const targetCategory = category || base.categorySuggestion;
  const [duplicates, shortageWarning] = await Promise.all([
    findPotentialDuplicates({
      requestId,
      category: targetCategory,
      description,
      approximateLocation,
    }),
    checkCategoryShortage(targetCategory),
  ]);

  return {
    advisoryOnly: true,
    ...base,
    shortageWarning,
    potentialDuplicates: duplicates,
    potentialDuplicateIds: duplicates.map((d) => d.requestId),
    generatedAt: new Date(),
  };
}

export async function getAiIntelligenceOverview() {
  const aws = getAwsStatus();
  const [unreviewedRequests, categoriesStatus] = await Promise.all([
    EmergencyRequest.find({ status: { $in: ['pending', 'verified'] } })
      .sort({ createdAt: -1 })
      .limit(30)
      .lean(),
    Promise.all(
      ['food', 'water', 'shelter', 'medical', 'rescue', 'police', 'other'].map(async (cat) => ({
        category: cat,
        ...(await checkCategoryShortage(cat)),
      }))
    ),
  ]);

  const priorityBreakdown = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const r of unreviewedRequests) {
    const lvl = r.urgencySuggestion?.level || 'medium';
    if (priorityBreakdown[lvl] !== undefined) priorityBreakdown[lvl] += 1;
  }

  return {
    providerStatus: {
      activeProvider: aws.bedrockConfigured
        ? `aws-bedrock (${aws.bedrockModelId})`
        : process.env.AI_PROVIDER === 'openai' && process.env.AI_API_KEY
        ? 'openai'
        : 'rule-based-fallback',
      bedrockConfigured: aws.bedrockConfigured,
      advisoryOnlyPolicy: 'AI never auto-approves, rejects, or dispatches emergency requests.',
    },
    priorityBreakdown,
    shortageOverview: categoriesStatus,
    queue: unreviewedRequests,
  };
}

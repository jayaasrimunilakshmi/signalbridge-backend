import { asyncHandler } from '../utils/AppError.js';
import {
  createResource,
  listResources,
  updateResource,
  verifyResource,
} from '../services/resourceService.js';
import { getResourceIntelligence } from '../resource-matching/resourceMatcher.js';

export const listPublicResources = asyncHandler(async (req, res) => {
  const result = await listResources(req.query, { publicOnly: true });
  res.status(200).json({
    success: true,
    disclaimer:
      'Resource availability is user-reported and coordinator-verified. Conditions during emergencies may change rapidly.',
    data: result,
  });
});

export const listAllResources = asyncHandler(async (req, res) => {
  const result = await listResources(req.query, { publicOnly: false });
  res.status(200).json({
    success: true,
    data: result,
  });
});

export const createResourceHandler = asyncHandler(async (req, res) => {
  const resource = await createResource(req.body, req.user, req.ip);
  res.status(201).json({
    success: true,
    message:
      resource.verificationStatus === 'approved'
        ? 'Resource listing created and published.'
        : 'Resource listing submitted for coordinator verification.',
    data: { resource },
  });
});

export const updateResourceHandler = asyncHandler(async (req, res) => {
  const resource = await updateResource(req.params.resourceId, req.body, req.user, req.ip);
  res.status(200).json({
    success: true,
    message: 'Resource updated.',
    data: { resource },
  });
});

export const verifyResourceHandler = asyncHandler(async (req, res) => {
  const resource = await verifyResource(
    req.params.resourceId,
    req.body.verificationStatus,
    req.user,
    req.ip
  );
  res.status(200).json({
    success: true,
    message: 'Resource verification status updated.',
    data: { resource },
  });
});

export const getResourceIntelligenceHandler = asyncHandler(async (req, res) => {
  const data = await getResourceIntelligence();
  res.status(200).json({
    success: true,
    data,
  });
});

import { Assignment } from '../models/Assignment.js';
import { EmergencyRequest } from '../models/EmergencyRequest.js';
import { AppError, asyncHandler } from '../utils/AppError.js';
import {
  cancelCitizenRequest,
  confirmIncidentResolution,
  createEmergencyRequest,
  getCitizenDashboardSummary,
  getRequestById,
  listEmergencyRequests,
  updateCitizenRequest,
  verifyEmergencyRequest,
} from '../services/requestService.js';
import { acceptIncidentAtomically, escalateIncident } from '../services/escalationService.js';
import {
  createAttachmentDownloadUrl,
  createAttachmentUploadTarget,
  readLocalAttachmentFile,
  saveLocalAttachmentFile,
  validateAttachmentMetadata,
} from '../services/awsS3Service.js';
import { recordActivity } from '../utils/auditLogger.js';

export const acceptIncidentHandler = asyncHandler(async (req, res) => {
  const result = await acceptIncidentAtomically({
    requestId: req.params.requestId,
    responderUser: req.user,
    notes: req.body?.notes || '',
    ipAddress: req.ip,
  });
  res.status(200).json({
    success: true,
    message: 'Incident accepted cleanly as primary responder.',
    data: result,
  });
});

export const escalateIncidentHandler = asyncHandler(async (req, res) => {
  const result = await escalateIncident({
    requestId: req.params.requestId,
    reason: req.body?.reason || 'Manually escalated by responder/coordinator',
    actorUser: req.user,
    markConnectivityUnconfirmed: Boolean(req.body?.markConnectivityUnconfirmed),
    ipAddress: req.ip,
  });
  res.status(200).json({
    success: true,
    message: 'Incident escalated and eligible backups notified.',
    data: result,
  });
});

export const confirmResolvedHandler = asyncHandler(async (req, res) => {
  const requestDoc = await confirmIncidentResolution(
    req.params.requestId,
    { notes: req.body?.notes || '' },
    req.user,
    req.ip
  );
  res.status(200).json({
    success: true,
    message: 'Emergency incident resolution confirmed.',
    data: { request: requestDoc },
  });
});

export const getCitizenSummary = asyncHandler(async (req, res) => {
  const summary = await getCitizenDashboardSummary(req.user);
  res.status(200).json({
    success: true,
    data: summary,
  });
});

export const createRequest = asyncHandler(async (req, res) => {
  const doc = await createEmergencyRequest(req.body, req.user, req.ip);
  res.status(201).json({
    success: true,
    message: 'Emergency request created successfully.',
    data: { request: doc },
  });
});

export const listRequests = asyncHandler(async (req, res) => {
  const result = await listEmergencyRequests(req.query, req.user);
  res.status(200).json({
    success: true,
    data: result,
  });
});

export const getRequest = asyncHandler(async (req, res) => {
  const doc = await getRequestById(req.params.requestId, req.user);
  res.status(200).json({
    success: true,
    data: { request: doc },
  });
});

export const updateRequest = asyncHandler(async (req, res) => {
  const doc = await updateCitizenRequest(req.params.requestId, req.body, req.user, req.ip);
  res.status(200).json({
    success: true,
    message: 'Emergency request updated.',
    data: { request: doc },
  });
});

export const cancelRequest = asyncHandler(async (req, res) => {
  const doc = await cancelCitizenRequest(req.params.requestId, req.user, req.ip);
  res.status(200).json({
    success: true,
    message: 'Emergency request cancelled.',
    data: { request: doc },
  });
});

export const verifyRequest = asyncHandler(async (req, res) => {
  const doc = await verifyEmergencyRequest(req.params.requestId, req.body, req.user, req.ip);
  res.status(200).json({
    success: true,
    message: 'Request verification updated.',
    data: { request: doc },
  });
});

export const getAttachmentPresign = asyncHandler(async (req, res) => {
  const reqDoc = await getRequestById(req.params.requestId, req.user);
  const target = await createAttachmentUploadTarget({
    requestId: reqDoc.requestId,
    userId: req.user._id.toString(),
    ...req.body,
  });

  reqDoc.attachments.push({
    key: target.key,
    fileName: req.body.fileName,
    mimeType: req.body.mimeType,
    size: req.body.size,
    storageProvider: target.storageProvider,
  });
  await reqDoc.save();

  await recordActivity({
    actorId: req.user._id,
    actorRole: req.user.role,
    action: 'ATTACHMENT_PRESIGNED',
    entityType: 'EmergencyRequest',
    entityId: reqDoc.requestId,
    metadata: { storageProvider: target.storageProvider, mimeType: req.body.mimeType },
    ipAddress: req.ip,
  });

  res.status(200).json({
    success: true,
    data: target,
  });
});

export const uploadLocalAttachment = asyncHandler(async (req, res) => {
  const reqDoc = await getRequestById(req.params.requestId, req.user);
  const { key, fileName, mimeType, base64Data } = req.body;

  if (!key || !base64Data) {
    throw new AppError('Missing attachment key or data.', 400, 'INVALID_ATTACHMENT');
  }

  // Only accept a key this server issued for this request (blocks overwriting others' files).
  const issued = reqDoc.attachments.find((a) => a.key === key && a.storageProvider === 'local');
  if (!issued || !String(key).startsWith(`requests/${reqDoc.requestId}/`)) {
    throw new AppError('Unknown attachment key.', 403, 'INVALID_KEY');
  }

  const buffer = Buffer.from(base64Data, 'base64');
  validateAttachmentMetadata({ fileName, mimeType, size: buffer.length });
  await saveLocalAttachmentFile(key, buffer);

  const exists = reqDoc.attachments.some((a) => a.key === key);
  if (!exists) {
    reqDoc.attachments.push({
      key,
      fileName,
      mimeType,
      size: buffer.length,
      storageProvider: 'local',
    });
    await reqDoc.save();
  }

  res.status(200).json({
    success: true,
    message: 'Attachment uploaded to local fallback storage.',
    data: { key, storageProvider: 'local' },
  });
});

export const getAttachmentDownload = asyncHandler(async (req, res) => {
  const reqDoc = await getRequestById(req.params.requestId, req.user);
  const attachment = reqDoc.attachments.find((a) => a.key === req.query.key);
  if (!attachment) {
    throw new AppError('Attachment not found on this request.', 404, 'ATTACHMENT_NOT_FOUND');
  }

  const downloadInfo = await createAttachmentDownloadUrl(attachment);
  res.status(200).json({
    success: true,
    data: downloadInfo,
  });
});

export const serveLocalAttachment = asyncHandler(async (req, res) => {
  const key = String(req.query.key || '');
  const reqDoc = await EmergencyRequest.findOne({ 'attachments.key': key });
  if (!reqDoc) {
    throw new AppError('Attachment not found.', 404, 'ATTACHMENT_NOT_FOUND');
  }

  if (
    req.user.role === 'citizen' &&
    reqDoc.createdBy?.toString() !== req.user._id.toString()
  ) {
    throw new AppError('Access denied to private attachment.', 403, 'FORBIDDEN');
  }

  if (req.user.role === 'volunteer') {
    if (req.user.volunteerStatus !== 'verified') {
      throw new AppError('Volunteer verification required to access attachments.', 403, 'VOLUNTEER_NOT_VERIFIED');
    }
    const assigned = await Assignment.exists({
      requestRef: reqDoc._id,
      volunteerId: req.user._id,
    });
    if (!assigned) {
      throw new AppError('Access denied to unassigned request attachment.', 403, 'FORBIDDEN');
    }
  }

  const attachment = reqDoc.attachments.find((a) => a.key === key);
  const buffer = await readLocalAttachmentFile(key);
  res.setHeader('Content-Type', attachment?.mimeType || 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename="${String(attachment?.fileName || 'file').replace(/[^a-zA-Z0-9._-]/g, '_')}"`);
  res.send(buffer);
});

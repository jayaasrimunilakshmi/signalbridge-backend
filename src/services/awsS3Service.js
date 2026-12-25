import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { getAwsStatus, getS3Client } from '../config/aws.js';
import { AppError } from '../utils/AppError.js';

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
]);

const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5MB
const LOCAL_UPLOADS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../uploads');

function sanitizeFileName(fileName) {
  return String(fileName)
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 100);
}

export function validateAttachmentMetadata({ fileName, mimeType, size }) {
  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    throw new AppError(
      'Unsupported file type. Allowed types: JPEG, PNG, WebP, PDF.',
      400,
      'INVALID_FILE_TYPE'
    );
  }
  if (!size || size <= 0 || size > MAX_FILE_SIZE_BYTES) {
    throw new AppError('File size must be between 1 byte and 5 MB.', 400, 'INVALID_FILE_SIZE');
  }
  return sanitizeFileName(fileName);
}

/**
 * Generates a presigned S3 upload URL (or local fallback upload token) for request attachments.
 */
export async function createAttachmentUploadTarget({ requestId, userId, fileName, mimeType, size }) {
  const safeName = validateAttachmentMetadata({ fileName, mimeType, size });
  const randomId = crypto.randomBytes(8).toString('hex');
  const objectKey = `requests/${requestId}/${userId}-${randomId}-${safeName}`;

  const status = getAwsStatus();
  const s3Client = getS3Client();

  if (s3Client && status.s3Configured) {
    const command = new PutObjectCommand({
      Bucket: status.s3Bucket,
      Key: objectKey,
      ContentType: mimeType,
      ContentLength: size,
    });
    const uploadUrl = await getSignedUrl(s3Client, command, { expiresIn: 300 });
    return {
      storageProvider: 's3',
      key: objectKey,
      uploadUrl,
      method: 'PUT',
      headers: { 'Content-Type': mimeType },
      expiresInSeconds: 300,
    };
  }

  if (process.env.VERCEL) {
    throw new AppError('File storage is not configured. Set the Amazon S3 variables.', 503, 'STORAGE_UNAVAILABLE');
  }

  // Local fallback mode: client posts base64 or raw file to authenticated local upload endpoint
  return {
    storageProvider: 'local',
    key: objectKey,
    uploadUrl: `/api/requests/${requestId}/attachments/local-upload`,
    method: 'POST',
    headers: {},
    expiresInSeconds: 300,
  };
}

export async function createAttachmentDownloadUrl(attachment) {
  if (!attachment?.key) {
    throw new AppError('Attachment key missing.', 400, 'INVALID_ATTACHMENT');
  }

  const status = getAwsStatus();
  const s3Client = getS3Client();

  if (attachment.storageProvider === 's3' && s3Client && status.s3Configured) {
    const command = new GetObjectCommand({
      Bucket: status.s3Bucket,
      Key: attachment.key,
    });
    const url = await getSignedUrl(s3Client, command, { expiresIn: 300 });
    return { url, storageProvider: 's3', expiresInSeconds: 300 };
  }

  return {
    url: `/api/requests/attachments/local-file?key=${encodeURIComponent(attachment.key)}`,
    storageProvider: 'local',
    expiresInSeconds: 300,
  };
}

export async function saveLocalAttachmentFile(key, buffer) {
  if (key.includes('..') || path.isAbsolute(key)) {
    throw new AppError('Invalid attachment key.', 400, 'INVALID_KEY');
  }
  const targetPath = path.resolve(LOCAL_UPLOADS_DIR, key);
  if (!targetPath.startsWith(LOCAL_UPLOADS_DIR + path.sep)) {
    throw new AppError('Invalid attachment path.', 400, 'INVALID_KEY');
  }
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  await fs.writeFile(targetPath, buffer);
  return targetPath;
}

export async function readLocalAttachmentFile(key) {
  if (key.includes('..') || path.isAbsolute(key)) {
    throw new AppError('Invalid attachment key.', 400, 'INVALID_KEY');
  }
  const targetPath = path.resolve(LOCAL_UPLOADS_DIR, key);
  if (!targetPath.startsWith(LOCAL_UPLOADS_DIR + path.sep)) {
    throw new AppError('Invalid attachment path.', 400, 'INVALID_KEY');
  }
  try {
    return await fs.readFile(targetPath);
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new AppError('Attachment file not found.', 404, 'ATTACHMENT_NOT_FOUND');
    }
    throw err;
  }
}

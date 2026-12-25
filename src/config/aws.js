import { S3Client } from '@aws-sdk/client-s3';
import { SESClient } from '@aws-sdk/client-ses';
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { SNSClient } from '@aws-sdk/client-sns';

/**
 * Modular AWS SDK v3 configuration.
 * Gracefully degrades to local development mode when AWS credentials/resources are not set.
 */
export function getAwsStatus() {
  const region = process.env.AWS_REGION || 'us-east-1';
  const hasExplicitCreds = Boolean(
    process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY
  );
  // Vercel exposes Lambda variables that grant no access to your AWS account.
  const hasIamRole = !process.env.VERCEL && Boolean(
    process.env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI || process.env.AWS_EXECUTION_ENV
  );
  const credentialsAvailable = hasExplicitCreds || hasIamRole;

  const s3Bucket = process.env.AWS_S3_BUCKET || '';
  const sesFromEmail = process.env.AWS_SES_FROM_EMAIL || '';
  const bedrockModelId = process.env.AWS_BEDROCK_MODEL_ID || '';
  const snsTopicArn = process.env.AWS_SNS_TOPIC_ARN || '';

  return {
    region,
    credentialsAvailable,
    s3Configured: Boolean(credentialsAvailable && s3Bucket),
    sesConfigured: Boolean(credentialsAvailable && sesFromEmail),
    bedrockConfigured: Boolean(
      credentialsAvailable &&
        bedrockModelId &&
        (process.env.AI_PROVIDER || '').toLowerCase() === 'bedrock'
    ),
    snsConfigured: Boolean(credentialsAvailable && snsTopicArn),
    s3Bucket: s3Bucket || null,
    sesFromEmail: sesFromEmail || null,
    bedrockModelId: bedrockModelId || null,
    snsTopicArn: snsTopicArn || null,
    mode: credentialsAvailable ? 'aws' : 'local-fallback',
  };
}

function buildClientConfig() {
  const region = process.env.AWS_REGION || 'us-east-1';
  const config = { region };

  if (process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY) {
    config.credentials = {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    };
  }
  return config;
}

let s3ClientInstance = null;
let sesClientInstance = null;
let bedrockClientInstance = null;
let snsClientInstance = null;

export function getS3Client() {
  const status = getAwsStatus();
  if (!status.s3Configured) return null;
  if (!s3ClientInstance) {
    s3ClientInstance = new S3Client(buildClientConfig());
  }
  return s3ClientInstance;
}

export function getSesClient() {
  const status = getAwsStatus();
  if (!status.sesConfigured) return null;
  if (!sesClientInstance) {
    sesClientInstance = new SESClient(buildClientConfig());
  }
  return sesClientInstance;
}

export function getBedrockClient() {
  const status = getAwsStatus();
  if (!status.bedrockConfigured) return null;
  if (!bedrockClientInstance) {
    bedrockClientInstance = new BedrockRuntimeClient(buildClientConfig());
  }
  return bedrockClientInstance;
}

export function getSnsClient() {
  const status = getAwsStatus();
  if (!status.snsConfigured) return null;
  if (!snsClientInstance) {
    snsClientInstance = new SNSClient(buildClientConfig());
  }
  return snsClientInstance;
}

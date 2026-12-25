import { getAwsStatus } from '../config/aws.js';

/**
 * Lightweight EventBridge / CloudWatch structured telemetry emitter.
 * Uses structured JSON logs in CloudWatch/stdout locally without requiring AWS SDK calls unless configured.
 */
export function emitOperationalTelemetry(eventType, detail = {}) {
  const aws = getAwsStatus();
  const eventRecord = {
    source: 'signalbridge.api',
    detailType: eventType,
    timestamp: new Date().toISOString(),
    awsMode: aws.mode,
    detail,
  };

  if (process.env.NODE_ENV !== 'test') {
    console.info('[Telemetry]', JSON.stringify(eventRecord));
  }
  return eventRecord;
}

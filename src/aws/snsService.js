import { PublishCommand } from '@aws-sdk/client-sns';
import { getAwsStatus, getSnsClient } from '../config/aws.js';

/**
 * Publishes coordinator-approved alerts to Amazon SNS when configured,
 * or safely records local-only delivery when AWS SNS credentials/topic are absent.
 */
export async function publishAlertNotification({ title, message, severity, zone }) {
  const status = getAwsStatus();
  const snsClient = getSnsClient();

  if (snsClient && status.snsConfigured) {
    try {
      const resp = await snsClient.send(
        new PublishCommand({
          TopicArn: status.snsTopicArn,
          Subject: `[SignalBridge ${severity.toUpperCase()}] ${title}`.slice(0, 100),
          Message: JSON.stringify({
            title,
            message,
            severity,
            zone,
            publishedAt: new Date().toISOString(),
          }),
        })
      );
      return {
        provider: 'aws-sns',
        messageId: resp.MessageId || '',
      };
    } catch (err) {
      console.error('[SNS] Publish failed:', err.message);
      return {
        provider: 'aws-sns-error-fallback',
        messageId: '',
      };
    }
  }

  return {
    provider: 'local-only',
    messageId: '',
  };
}

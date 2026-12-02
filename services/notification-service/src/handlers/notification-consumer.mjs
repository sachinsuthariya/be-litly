import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import { getNotificationProvider } from '../providers/notification-provider.mjs';

const ddbClient = new DynamoDBClient({});
const docClient = DynamoDBDocumentClient.from(ddbClient);

/**
 * SQS Batch Consumer for Customer Notifications
 *
 * Implements:
 * 1. SNS Envelope unwrapping
 * 2. Idempotency Gatekeeper using atomic conditional PutCommand on UrlsTable
 * 3. Provider Strategy dispatch (Welcome email, security alerts)
 * 4. Partial Batch Failure reporting (ReportBatchItemFailures)
 *
 * @param {Object} event - SQS Event containing Records
 * @returns {Promise<{ batchItemFailures: Array<{ itemIdentifier: string }> }>}
 */
export const handler = async (event) => {
  const records = event?.Records || [];
  const batchItemFailures = [];
  const provider = getNotificationProvider();

  for (const record of records) {
    try {
      // 1. Unpack SNS envelope from SQS message body
      const snsEnvelope = JSON.parse(record.body || '{}');
      const payload = typeof snsEnvelope.Message === 'string'
        ? JSON.parse(snsEnvelope.Message)
        : (snsEnvelope.Message || {});

      const eventType = snsEnvelope.MessageAttributes?.eventType?.Value || payload.eventType;

      // 2. Derive unique idempotency key
      const idempotencyId = payload.eventId || record.messageId;
      const idempotencyKey = `IDEMP#${idempotencyId}`;

      // 3. Atomic Idempotency Check in DynamoDB
      // Single-table design: Partition key is `shortCode`. Marker uses IDEMP#<id> prefix.
      const tableName = process.env.URLS_TABLE;
      if (tableName) {
        try {
          await docClient.send(
            new PutCommand({
              TableName: tableName,
              Item: {
                shortCode: idempotencyKey,
                type: 'IDEMPOTENCY_MARKER',
                eventType,
                processedAt: new Date().toISOString(),
                ttl: Math.floor(Date.now() / 1000) + 86400 // Expire marker after 24h
              },
              ConditionExpression: 'attribute_not_exists(shortCode)'
            })
          );
        } catch (idempError) {
          if (idempError.name === 'ConditionalCheckFailedException') {
            console.warn(`[NotificationService] Duplicate event skipped: ${idempotencyKey}`);
            // Acknowledge without re-sending
            continue;
          }
          // Transient DynamoDB error: propagate to fail this item so SQS retries
          throw idempError;
        }
      }

      // 4. Dispatch notification according to eventType
      switch (eventType) {
        case 'USER_REGISTERED': {
          const recipient = payload.email;
          if (recipient) {
            await provider.sendEmail({
              to: recipient,
              subject: 'Welcome to Litly!',
              body: `Hello ${payload.name || 'there'}! Welcome to Litly URL shortener. Your account is active.`
            });
          } else {
            console.warn(`[NotificationService] USER_REGISTERED event missing email for user: ${payload.userId}`);
          }
          break;
        }

        case 'URL_DELETED': {
          const recipient = payload.email || (payload.userId ? `${payload.userId}@litly.internal` : null);
          if (recipient) {
            await provider.sendEmail({
              to: recipient,
              subject: 'Security Alert: Short URL Deleted',
              body: `Your short URL '${payload.shortCode}' has been permanently deleted.`
            });
          }
          break;
        }

        case 'URL_CREATED': {
          console.info(`[NotificationService] URL created audit notice: ${payload.shortCode}`);
          break;
        }

        default:
          console.info(`[NotificationService] Unhandled eventType: ${eventType}`);
          break;
      }
    } catch (recordError) {
      console.error(`[NotificationService] Failed to process notification record ${record.messageId}:`, recordError);
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }

  return { batchItemFailures };
};


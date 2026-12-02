import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';

// Initialize DynamoDB Document Client once per execution environment
const ddbClient = new DynamoDBClient({});
export const docClient = DynamoDBDocumentClient.from(ddbClient);

/**
 * Derives simplified device category from User-Agent string.
 */
export function determineDevice(userAgent = '') {
  if (!userAgent || typeof userAgent !== 'string') return 'other';
  const ua = userAgent.toLowerCase();
  if (ua.includes('ipad') || ua.includes('tablet')) return 'tablet';
  if (ua.includes('mobi') || ua.includes('android') || ua.includes('iphone')) return 'mobile';
  if (ua.includes('windows') || ua.includes('macintosh') || ua.includes('linux')) return 'desktop';
  return 'other';
}

/**
 * Normalizes identifier into a safe DynamoDB attribute key component.
 */
function sanitizeKey(str, defaultVal) {
  if (!str || typeof str !== 'string') return defaultVal;
  const clean = str.replace(/[^a-zA-Z0-9]/g, '_').toLowerCase();
  return clean.length > 0 ? clean : defaultVal;
}

/**
 * SQS Event Consumer Handler
 * Processes batches of URL_CLICKED events and increments atomic DynamoDB counters.
 */
export async function handler(event) {
  const tableName = process.env.URLS_TABLE;
  const records = event?.Records || [];
  const batchItemFailures = [];

  for (const record of records) {
    try {
      // 1. Unpack SNS-over-SQS envelope
      let payload;
      const rawBody = JSON.parse(record.body);
      if (rawBody.Type === 'Notification' && rawBody.Message) {
        payload = typeof rawBody.Message === 'string' ? JSON.parse(rawBody.Message) : rawBody.Message;
      } else {
        payload = rawBody;
      }

      const eventData = payload?.data || {};
      const shortCode = eventData.shortCode;

      if (!shortCode) {
        console.warn('Skipping event with missing shortCode:', record.messageId);
        continue;
      }

      // 2. Extract dimensions
      const device = sanitizeKey(eventData.device || determineDevice(eventData.userAgent), 'other');
      const country = sanitizeKey(eventData.country, 'unknown').toUpperCase();

      // 3. Atomically increment totalClicks, device counter, and country counter
      // Top-level 'ADD' in DynamoDB automatically creates the attribute with value 1 if missing!
      const devAttr = `dev_${device}`;
      const geoAttr = `geo_${country}`;

      await docClient.send(
        new UpdateCommand({
          TableName: tableName,
          Key: { shortCode },
          UpdateExpression: 'ADD totalClicks :one, #dev :one, #geo :one',
          ExpressionAttributeNames: {
            '#dev': devAttr,
            '#geo': geoAttr,
          },
          ExpressionAttributeValues: {
            ':one': 1,
          },
        })
      );
    } catch (err) {
      console.error('Failed to process click record:', record.messageId, err);
      // Report partial batch failure so SQS re-queues only the failed message
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }

  return { batchItemFailures };
}
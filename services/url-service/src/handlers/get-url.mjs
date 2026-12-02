import crypto from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { SNSClient, PublishCommand } from '@aws-sdk/client-sns';

// Initialize clients once per Lambda execution environment
const ddbClient = new DynamoDBClient({});
export const docClient = DynamoDBDocumentClient.from(ddbClient);
export const snsClient = new SNSClient({});

// Matches alphanumeric short codes (e.g. 4 to 16 chars)
const SHORT_CODE_REGEX = /^[a-zA-Z0-9]{4,16}$/;

/**
 * Lambda handler for GET /{shortCode}
 * Resolves shortCode to the target longUrl, emits an asynchronous URL_CLICKED domain event,
 * and returns an HTTP 302 redirect.
 */
export async function handler(event) {
  const tableName = process.env.URLS_TABLE;
  const eventTopicArn = process.env.EVENT_TOPIC_ARN;
  const shortCode = event?.pathParameters?.shortCode;

  // 1. Validate input parameter
  if (!shortCode || !SHORT_CODE_REGEX.test(shortCode)) {
    return {
      statusCode: 400,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Invalid or missing shortCode parameter' }),
    };
  }

  // 2. Fetch mapping from DynamoDB (eventually consistent point lookup)
  try {
    const response = await docClient.send(
      new GetCommand({
        TableName: tableName,
        Key: { shortCode },
        ConsistentRead: false,
      })
    );

    if (!response.Item || !response.Item.longUrl) {
      return {
        statusCode: 404,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'Short URL not found' }),
      };
    }

    const item = response.Item;

    // 3. Asynchronously emit URL_CLICKED telemetry event to SNS Topic
    if (eventTopicArn) {
      try {
        await snsClient.send(
          new PublishCommand({
            TopicArn: eventTopicArn,
            Message: JSON.stringify({
              eventId: crypto.randomUUID(),
              eventType: 'URL_CLICKED',
              eventVersion: '1.0',
              timestamp: new Date().toISOString(),
              source: 'litly.url-service',
              data: {
                shortCode,
                longUrl: item.longUrl,
                userId: item.userId || null,
                ipAddress: event?.requestContext?.identity?.sourceIp || null,
                userAgent: event?.headers?.['User-Agent'] || event?.headers?.['user-agent'] || null,
                referrer: event?.headers?.Referer || event?.headers?.referer || null,
              },
            }),
            MessageAttributes: {
              eventType: {
                DataType: 'String',
                StringValue: 'URL_CLICKED',
              },
            },
          })
        );
      } catch (publishErr) {
        // Redirection must NEVER fail if background telemetry publishing fails
        console.warn('Failed to publish URL_CLICKED event to SNS:', publishErr);
      }
    }

    // 4. Return HTTP 302 redirect to original destination
    return {
      statusCode: 302,
      headers: {
        Location: item.longUrl,
        'Cache-Control': 'private, max-age=90',
      },
      body: '',
    };
  } catch (error) {
    console.error('DynamoDB GetCommand failure:', error);
    return {
      statusCode: 500,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Internal server error' }),
    };
  }
}

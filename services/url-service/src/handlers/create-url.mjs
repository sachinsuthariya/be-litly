import crypto from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import { SNSClient, PublishCommand } from '@aws-sdk/client-sns';

// Initialize clients outside the handler to reuse TCP/TLS connections
const ddbClient = new DynamoDBClient({});
export const docClient = DynamoDBDocumentClient.from(ddbClient);
export const snsClient = new SNSClient({});

const BASE62_CHARS = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
const MAX_COLLISION_RETRIES = 3;

/**
 * Extracts verified user identity.
 * In production: Injected by API Gateway authorizer into requestContext.
 * In testing/local: Can also read from x-user-id header.
 */
export function extractUserId(event) {
  if (event?.requestContext?.authorizer?.claims?.sub) {
    return event.requestContext.authorizer.claims.sub;
  }
  if (event?.requestContext?.authorizer?.principalId) {
    return event.requestContext.authorizer.principalId;
  }
  const headerUserId = event?.headers?.['x-user-id'] || event?.headers?.['X-User-Id'];
  if (headerUserId) {
    return headerUserId;
  }
  // Authorization Bearer token fallback for Swagger UI / curl local testing
  const authHeader = event?.headers?.Authorization || event?.headers?.authorization;
  if (authHeader && typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) {
      if (token.includes('.')) {
        try {
          const payloadPart = token.split('.')[1];
          const decoded = JSON.parse(Buffer.from(payloadPart, 'base64').toString('utf8'));
          if (decoded.sub) return decoded.sub;
        } catch {
          // not a JSON JWT, fallback to token string
        }
      }
      return token;
    }
  }
  return null;
}

/**
 * Generates a cryptographically random Base62 string of specified length.
 */
export function generateShortCode(length = 6) {
  const bytes = crypto.randomBytes(length);
  let result = '';
  for (let i = 0; i < length; i++) {
    result += BASE62_CHARS[bytes[i] % 62];
  }
  return result;
}

/**
 * Validates that the input is a valid HTTP or HTTPS URL.
 */
export function validateUrl(urlCandidate) {
  if (typeof urlCandidate !== 'string' || urlCandidate.trim() === '') {
    return { valid: false, error: 'longUrl must be a non-empty string' };
  }

  try {
    const parsed = new URL(urlCandidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { valid: false, error: 'URL must use http or https protocol' };
    }

    // SSRF Protection: Reject private networks, loopbacks, and cloud metadata endpoints
    const hostname = parsed.hostname.toLowerCase();
    const isPrivateOrLoopback =
      hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      hostname === '127.0.0.1' ||
      hostname === '::1' ||
      hostname === '169.254.169.254' ||
      /^10\./.test(hostname) ||
      /^192\.168\./.test(hostname) ||
      /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(hostname) ||
      /^169\.254\./.test(hostname);

    if (isPrivateOrLoopback) {
      return {
        valid: false,
        error: 'Destination URL cannot point to internal or private network addresses (SSRF protection)'
      };
    }

    return { valid: true, url: parsed.toString() };
  } catch {
    return { valid: false, error: 'Invalid URL format' };
  }
}

/**
 * Lambda handler for POST /urls
 */
export async function handler(event) {
  const tableName = process.env.URLS_TABLE;
  const eventTopicArn = process.env.EVENT_TOPIC_ARN;

  // 1. Parse request payload
  if (!event || !event.body) {
    return {
      statusCode: 400,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Missing request body' }),
    };
  }

  let body;
  try {
    const rawBody = event.isBase64Encoded
      ? Buffer.from(event.body, 'base64').toString('utf8')
      : event.body;
    body = typeof rawBody === 'string' ? JSON.parse(rawBody) : rawBody;
  } catch {
    return {
      statusCode: 400,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Malformed JSON payload' }),
    };
  }

  // 2. Validate longUrl
  const validation = validateUrl(body?.longUrl);
  if (!validation.valid) {
    return {
      statusCode: 400,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: validation.error }),
    };
  }

  const longUrl = validation.url;
  const userId = extractUserId(event);

  // 3. Persist to DynamoDB with collision retry loop
  for (let attempt = 1; attempt <= MAX_COLLISION_RETRIES; attempt++) {
    const shortCode = generateShortCode();
    const createdAt = new Date().toISOString();

    const item = {
      shortCode,
      longUrl,
      createdAt,
    };
    if (userId) {
      item.userId = userId;
    }

    try {
      await docClient.send(
        new PutCommand({
          TableName: tableName,
          Item: item,
          ConditionExpression: 'attribute_not_exists(shortCode)',
        })
      );

      // 4. Asynchronous Domain Event: Publish URL_CREATED to SNS Fan-Out Topic
      if (eventTopicArn) {
        try {
          await snsClient.send(
            new PublishCommand({
              TopicArn: eventTopicArn,
              Message: JSON.stringify({
                eventId: crypto.randomUUID(),
                eventType: 'URL_CREATED',
                eventVersion: '1.0',
                timestamp: createdAt,
                source: 'litly.url-service',
                data: {
                  shortCode,
                  longUrl,
                  userId: userId || null,
                },
              }),
              MessageAttributes: {
                eventType: {
                  DataType: 'String',
                  StringValue: 'URL_CREATED',
                },
              },
            })
          );
        } catch (publishErr) {
          // Warning: Never fail a successful URL creation if asynchronous event publishing fails
          console.warn('Failed to publish URL_CREATED event to SNS:', publishErr);
        }
      }

      // Return success response
      const responsePayload = { shortCode, longUrl };
      if (userId) {
        responsePayload.userId = userId;
      }

      return {
        statusCode: 201,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(responsePayload),
      };
    } catch (error) {
      if (error.name === 'ConditionalCheckFailedException') {
        console.warn(`Short code collision for ${shortCode} on attempt ${attempt}. Retrying...`);
        continue;
      }

      console.error('DynamoDB PutCommand failure:', error);
      return {
        statusCode: 500,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'Internal server error' }),
      };
    }
  }

  console.error(`Failed to generate a unique short code after ${MAX_COLLISION_RETRIES} attempts.`);
  return {
    statusCode: 503,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ error: 'Could not generate unique short code. Please try again.' }),
  };
}

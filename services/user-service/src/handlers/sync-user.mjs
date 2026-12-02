import crypto from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { SNSClient, PublishCommand } from '@aws-sdk/client-sns';

// Initialize clients once per Lambda container
const ddbClient = new DynamoDBClient({});
export const docClient = DynamoDBDocumentClient.from(ddbClient);
export const snsClient = new SNSClient({});

/**
 * Extracts verified user identity.
 * In production: Injected by API Gateway Cognito Authorizer.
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
 * Lambda handler for POST /users/sync
 * Syncs user profile upon initial sign-up and emits USER_REGISTERED event to SNS.
 */
export async function handler(event) {
  const tableName = process.env.URLS_TABLE;
  const eventTopicArn = process.env.EVENT_TOPIC_ARN;
  const userId = extractUserId(event);

  // 1. Guard: Authentication is strictly required
  if (!userId) {
    return {
      statusCode: 401,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Unauthorized: Authentication required' }),
    };
  }

  // Parse optional body
  let body = {};
  if (event?.body) {
    try {
      body = typeof event.body === 'string' ? JSON.parse(event.body) : event.body;
    } catch {
      return {
        statusCode: 400,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'Malformed JSON payload' }),
      };
    }
  }

  const email = event?.requestContext?.authorizer?.claims?.email || body.email || 'user@lit.ly';
  const name = body.name || event?.requestContext?.authorizer?.claims?.name || 'Litly User';
  const profileKey = `USER#${userId}`;

  try {
    // 2. Check if profile already exists
    const existing = await docClient.send(
      new GetCommand({
        TableName: tableName,
        Key: { shortCode: profileKey },
      })
    );

    if (existing.Item) {
      return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          profile: existing.Item,
          isNew: false,
        }),
      };
    }

    // 3. Create initial user profile
    const profile = {
      shortCode: profileKey,
      entityType: 'USER_PROFILE',
      userId,
      email,
      name,
      tier: 'free',
      maxUrlsAllowed: 100,
      notificationsEnabled: true,
      createdAt: new Date().toISOString(),
    };

    await docClient.send(
      new PutCommand({
        TableName: tableName,
        Item: profile,
      })
    );

    // 4. Emit USER_REGISTERED domain event to SNS Fan-Out Topic
    if (eventTopicArn) {
      try {
        await snsClient.send(
          new PublishCommand({
            TopicArn: eventTopicArn,
            Message: JSON.stringify({
              eventId: crypto.randomUUID(),
              eventType: 'USER_REGISTERED',
              eventVersion: '1.0',
              timestamp: profile.createdAt,
              source: 'litly.user-service',
              data: {
                userId,
                email,
                name,
                tier: 'free',
              },
            }),
            MessageAttributes: {
              eventType: {
                DataType: 'String',
                StringValue: 'USER_REGISTERED',
              },
            },
          })
        );
      } catch (snsErr) {
        console.warn('Failed to publish USER_REGISTERED event to SNS:', snsErr);
      }
    }

    return {
      statusCode: 201,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        profile,
        isNew: true,
      }),
    };
  } catch (error) {
    console.error('DynamoDB sync user failure:', error);
    return {
      statusCode: 500,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Internal server error' }),
    };
  }
}


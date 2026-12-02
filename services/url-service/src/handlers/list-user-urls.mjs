import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';

// Initialize the DynamoDB client once per Lambda execution environment
const ddbClient = new DynamoDBClient({});
export const docClient = DynamoDBDocumentClient.from(ddbClient);

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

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
 * Lambda handler for GET /users/me/urls
 * Queries URLs owned by the authenticated user using the UserUrlsIndex GSI.
 */
export async function handler(event) {
  const tableName = process.env.URLS_TABLE;
  const userId = extractUserId(event);

  // 1. Guard: Authentication is strictly required
  if (!userId) {
    return {
      statusCode: 401,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Unauthorized: Authentication required' }),
    };
  }

  // 2. Parse and clamp limit
  let limit = DEFAULT_LIMIT;
  if (event?.queryStringParameters?.limit !== undefined) {
    const parsedLimit = Number.parseInt(event.queryStringParameters.limit, 10);
    if (Number.isNaN(parsedLimit) || parsedLimit < 1) {
      return {
        statusCode: 400,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'limit must be a positive integer' }),
      };
    }
    limit = Math.min(parsedLimit, MAX_LIMIT);
  }

  // 3. Parse optional nextToken cursor
  let exclusiveStartKey;
  if (event?.queryStringParameters?.nextToken) {
    try {
      const decoded = Buffer.from(event.queryStringParameters.nextToken, 'base64').toString('utf8');
      exclusiveStartKey = JSON.parse(decoded);
      if (typeof exclusiveStartKey !== 'object' || exclusiveStartKey === null) {
        throw new Error();
      }
    } catch {
      return {
        statusCode: 400,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'Invalid nextToken parameter' }),
      };
    }
  }

  // 4. Execute targeted GSI query
  try {
    const queryInput = {
      TableName: tableName,
      IndexName: 'UserUrlsIndex',
      KeyConditionExpression: 'userId = :uid',
      ExpressionAttributeValues: {
        ':uid': userId,
      },
      ScanIndexForward: false, // Descending order: newest links first
      Limit: limit,
    };

    if (exclusiveStartKey) {
      queryInput.ExclusiveStartKey = exclusiveStartKey;
    }

    const response = await docClient.send(new QueryCommand(queryInput));

    let nextToken = null;
    if (response.LastEvaluatedKey) {
      nextToken = Buffer.from(JSON.stringify(response.LastEvaluatedKey)).toString('base64');
    }

    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: response.Items || [],
        count: (response.Items || []).length,
        nextToken,
      }),
    };
  } catch (error) {
    console.error('DynamoDB QueryCommand on UserUrlsIndex failure:', error);
    return {
      statusCode: 500,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Internal server error' }),
    };
  }
}


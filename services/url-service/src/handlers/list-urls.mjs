import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, ScanCommand } from '@aws-sdk/lib-dynamodb';

// Initialize the DynamoDB client once per execution container
const client = new DynamoDBClient({});
export const docClient = DynamoDBDocumentClient.from(client);

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

/**
 * Lambda handler for GET /urls
 * Scans URLs with server-side pagination (limit + opaque nextToken cursor).
 */
export async function handler(event) {
  const tableName = process.env.URLS_TABLE;

  // 1. Parse and validate 'limit' query parameter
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

  // 2. Parse and decode 'nextToken' cursor if provided
  let exclusiveStartKey;
  if (event?.queryStringParameters?.nextToken) {
    try {
      const decoded = Buffer.from(event.queryStringParameters.nextToken, 'base64').toString('utf8');
      exclusiveStartKey = JSON.parse(decoded);
      if (typeof exclusiveStartKey !== 'object' || exclusiveStartKey === null) {
        throw new Error('Invalid cursor shape');
      }
    } catch {
      return {
        statusCode: 400,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'Invalid nextToken parameter' }),
      };
    }
  }

  // 3. Execute DynamoDB Scan with strict limit and cursor
  try {
    const scanInput = {
      TableName: tableName,
      Limit: limit,
    };

    if (exclusiveStartKey) {
      scanInput.ExclusiveStartKey = exclusiveStartKey;
    }

    const response = await docClient.send(new ScanCommand(scanInput));

    // 4. Encode LastEvaluatedKey into opaque URL-safe base64 token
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
    console.error('DynamoDB ScanCommand failure:', error);
    return {
      statusCode: 500,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Internal server error' }),
    };
  }
}


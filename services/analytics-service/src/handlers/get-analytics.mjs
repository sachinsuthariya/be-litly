import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';

// Initialize DynamoDB Document Client once per execution environment
const ddbClient = new DynamoDBClient({});
export const docClient = DynamoDBDocumentClient.from(ddbClient);

const SHORT_CODE_REGEX = /^[a-zA-Z0-9]{4,16}$/;

/**
 * Lambda handler for GET /urls/{shortCode}/analytics
 * Fetches the URL item and formats its aggregated atomic counters.
 */
export async function handler(event) {
  const tableName = process.env.URLS_TABLE;
  const shortCode = event?.pathParameters?.shortCode;

  // 1. Validate shortCode
  if (!shortCode || !SHORT_CODE_REGEX.test(shortCode)) {
    return {
      statusCode: 400,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Invalid or missing shortCode parameter' }),
    };
  }

  // 2. Fetch URL item from DynamoDB
  try {
    const response = await docClient.send(
      new GetCommand({
        TableName: tableName,
        Key: { shortCode },
        ConsistentRead: false,
      })
    );

    if (!response.Item) {
      return {
        statusCode: 404,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'Short URL not found' }),
      };
    }

    const item = response.Item;

    // 3. Assemble device and country breakdown maps from top-level atomic counters
    const devices = {};
    const countries = {};

    for (const [key, value] of Object.entries(item)) {
      if (key.startsWith('dev_')) {
        devices[key.slice(4)] = value;
      } else if (key.startsWith('geo_')) {
        countries[key.slice(4)] = value;
      }
    }

    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shortCode: item.shortCode,
        longUrl: item.longUrl,
        createdAt: item.createdAt,
        totalClicks: item.totalClicks || 0,
        devices,
        countries,
      }),
    };
  } catch (error) {
    console.error('DynamoDB GetCommand analytics failure:', error);
    return {
      statusCode: 500,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Internal server error' }),
    };
  }
}


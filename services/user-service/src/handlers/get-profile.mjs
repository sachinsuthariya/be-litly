import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { extractUserId } from './sync-user.mjs';

const ddbClient = new DynamoDBClient({});
export const docClient = DynamoDBDocumentClient.from(ddbClient);

/**
 * Lambda handler for GET /users/me
 * Retrieves the authenticated user's profile and tier preferences.
 */
export async function handler(event) {
  const tableName = process.env.URLS_TABLE;
  const userId = extractUserId(event);

  if (!userId) {
    return {
      statusCode: 401,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Unauthorized: Authentication required' }),
    };
  }

  try {
    const response = await docClient.send(
      new GetCommand({
        TableName: tableName,
        Key: { shortCode: `USER#${userId}` },
      })
    );

    if (!response.Item) {
      return {
        statusCode: 404,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'User profile not found. Please sync profile.' }),
      };
    }

    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profile: response.Item }),
    };
  } catch (error) {
    console.error('DynamoDB GetProfile failure:', error);
    return {
      statusCode: 500,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Internal server error' }),
    };
  }
}


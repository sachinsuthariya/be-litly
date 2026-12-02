import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { extractUserId } from './sync-user.mjs';

const ddbClient = new DynamoDBClient({});
export const docClient = DynamoDBDocumentClient.from(ddbClient);

/**
 * Lambda handler for PATCH /users/me
 * Updates user preferences (name, notificationsEnabled).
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

  if (!event || !event.body) {
    return {
      statusCode: 400,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Missing request body' }),
    };
  }

  let body;
  try {
    body = typeof event.body === 'string' ? JSON.parse(event.body) : event.body;
  } catch {
    return {
      statusCode: 400,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Malformed JSON payload' }),
    };
  }

  const updates = [];
  const expressionAttributeNames = {};
  const expressionAttributeValues = {};

  if (body.name !== undefined) {
    updates.push('#name = :name');
    expressionAttributeNames['#name'] = 'name';
    expressionAttributeValues[':name'] = String(body.name);
  }

  if (body.notificationsEnabled !== undefined) {
    updates.push('notificationsEnabled = :ne');
    expressionAttributeValues[':ne'] = Boolean(body.notificationsEnabled);
  }

  if (updates.length === 0) {
    return {
      statusCode: 400,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'No valid fields provided for update' }),
    };
  }

  try {
    const response = await docClient.send(
      new UpdateCommand({
        TableName: tableName,
        Key: { shortCode: `USER#${userId}` },
        UpdateExpression: `SET ${updates.join(', ')}`,
        ConditionExpression: 'attribute_exists(shortCode)',
        ...(Object.keys(expressionAttributeNames).length > 0 && {
          ExpressionAttributeNames: expressionAttributeNames,
        }),
        ExpressionAttributeValues: expressionAttributeValues,
        ReturnValues: 'ALL_NEW',
      })
    );

    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'Profile updated successfully',
        profile: response.Attributes,
      }),
    };
  } catch (error) {
    if (error.name === 'ConditionalCheckFailedException') {
      return {
        statusCode: 404,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'User profile not found. Please sync profile first.' }),
      };
    }

    console.error('DynamoDB UpdateProfile failure:', error);
    return {
      statusCode: 500,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Internal server error' }),
    };
  }
}


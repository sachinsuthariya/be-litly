import crypto from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, DeleteCommand } from '@aws-sdk/lib-dynamodb';
import { SNSClient, PublishCommand } from '@aws-sdk/client-sns';

// Initialize clients once per execution container
const ddbClient = new DynamoDBClient({});
export const docClient = DynamoDBDocumentClient.from(ddbClient);
export const snsClient = new SNSClient({});

const SHORT_CODE_REGEX = /^[a-zA-Z0-9]{4,16}$/;

/**
 * Lambda handler for DELETE /urls/{shortCode}
 * Deletes a short URL from DynamoDB conditionally and publishes a URL_DELETED domain event.
 */
export async function handler(event) {
  const tableName = process.env.URLS_TABLE;
  const eventTopicArn = process.env.EVENT_TOPIC_ARN;
  const shortCode = event?.pathParameters?.shortCode;

  // 1. Validate shortCode
  if (!shortCode || !SHORT_CODE_REGEX.test(shortCode)) {
    return {
      statusCode: 400,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Invalid or missing shortCode parameter' }),
    };
  }

  // 2. Perform conditional delete
  try {
    await docClient.send(
      new DeleteCommand({
        TableName: tableName,
        Key: { shortCode },
        ConditionExpression: 'attribute_exists(shortCode)',
      })
    );

    // 3. Emit URL_DELETED domain event to SNS Fan-Out Topic
    if (eventTopicArn) {
      try {
        await snsClient.send(
          new PublishCommand({
            TopicArn: eventTopicArn,
            Message: JSON.stringify({
              eventId: crypto.randomUUID(),
              eventType: 'URL_DELETED',
              eventVersion: '1.0',
              timestamp: new Date().toISOString(),
              source: 'litly.url-service',
              data: {
                shortCode,
              },
            }),
            MessageAttributes: {
              eventType: {
                DataType: 'String',
                StringValue: 'URL_DELETED',
              },
            },
          })
        );
      } catch (publishErr) {
        console.warn('Failed to publish URL_DELETED event to SNS:', publishErr);
      }
    }

    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'Short URL deleted successfully',
        shortCode,
      }),
    };
  } catch (error) {
    if (error.name === 'ConditionalCheckFailedException') {
      return {
        statusCode: 404,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'Short URL not found' }),
      };
    }

    console.error('DynamoDB DeleteCommand failure:', error);
    return {
      statusCode: 500,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Internal server error' }),
    };
  }
}

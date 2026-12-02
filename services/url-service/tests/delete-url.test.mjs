import { describe, it, expect, beforeEach } from '@jest/globals';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient, DeleteCommand } from '@aws-sdk/lib-dynamodb';
import { SNSClient, PublishCommand } from '@aws-sdk/client-sns';
import { handler } from '../src/handlers/delete-url.mjs';

const ddbMock = mockClient(DynamoDBDocumentClient);
const snsMock = mockClient(SNSClient);

describe('DELETE /urls/{shortCode} - deleteUrl handler', () => {
  beforeEach(() => {
    ddbMock.reset();
    snsMock.reset();
    process.env.URLS_TABLE = 'litly-test-urls';
    delete process.env.EVENT_TOPIC_ARN;
  });

  describe('Validation errors (400)', () => {
    it('returns 400 when event has no pathParameters', async () => {
      const response = await handler({});
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error).toContain('Invalid or missing shortCode');
    });

    it('returns 400 when shortCode is missing from pathParameters', async () => {
      const response = await handler({ pathParameters: {} });
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error).toContain('Invalid or missing shortCode');
    });

    it('returns 400 when shortCode is invalid format', async () => {
      const response = await handler({
        pathParameters: { shortCode: 'invalid!#@' },
      });
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error).toContain('Invalid or missing shortCode');
    });
  });

  describe('Not Found (404)', () => {
    it('returns 404 when item does not exist (ConditionalCheckFailedException)', async () => {
      const conditionError = new Error('The conditional request failed');
      conditionError.name = 'ConditionalCheckFailedException';
      ddbMock.on(DeleteCommand).rejects(conditionError);

      const response = await handler({
        pathParameters: { shortCode: 'nonEx1' },
      });

      expect(response.statusCode).toBe(404);
      const body = JSON.parse(response.body);
      expect(body.error).toBe('Short URL not found');

      const deleteCalls = ddbMock.commandCalls(DeleteCommand);
      expect(deleteCalls.length).toBe(1);
      expect(deleteCalls[0].args[0].input.ConditionExpression).toBe('attribute_exists(shortCode)');
    });
  });

  describe('Success path (200)', () => {
    it('deletes item and returns 200 with confirmation', async () => {
      ddbMock.on(DeleteCommand).resolves({});

      const response = await handler({
        pathParameters: { shortCode: 'abc123' },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.message).toContain('deleted successfully');
      expect(body.shortCode).toBe('abc123');

      const deleteCalls = ddbMock.commandCalls(DeleteCommand);
      expect(deleteCalls.length).toBe(1);
      const input = deleteCalls[0].args[0].input;
      expect(input.TableName).toBe('litly-test-urls');
      expect(input.Key).toEqual({ shortCode: 'abc123' });
      expect(input.ConditionExpression).toBe('attribute_exists(shortCode)');
    });

    it('publishes URL_DELETED event to SNS topic when configured', async () => {
      process.env.EVENT_TOPIC_ARN = 'arn:aws:sns:us-east-1:123456789012:litly-events';
      ddbMock.on(DeleteCommand).resolves({});
      snsMock.on(PublishCommand).resolves({ MessageId: 'msg-del-1' });

      const response = await handler({
        pathParameters: { shortCode: 'del123' },
      });

      expect(response.statusCode).toBe(200);

      const snsCalls = snsMock.commandCalls(PublishCommand);
      expect(snsCalls.length).toBe(1);
      const snsInput = snsCalls[0].args[0].input;
      expect(snsInput.TopicArn).toBe('arn:aws:sns:us-east-1:123456789012:litly-events');
      const message = JSON.parse(snsInput.Message);
      expect(message.eventType).toBe('URL_DELETED');
      expect(message.data.shortCode).toBe('del123');
      expect(snsInput.MessageAttributes.eventType.StringValue).toBe('URL_DELETED');
    });
  });

  describe('Internal database failures (500)', () => {
    it('returns 500 without leaking internal error details on failure', async () => {
      const genericError = new Error('Internal DynamoDB cluster error');
      ddbMock.on(DeleteCommand).rejects(genericError);

      const response = await handler({
        pathParameters: { shortCode: 'abc123' },
      });

      expect(response.statusCode).toBe(500);
      const body = JSON.parse(response.body);
      expect(body.error).toBe('Internal server error');
      expect(response.body).not.toContain('Internal DynamoDB cluster error');
    });
  });
});

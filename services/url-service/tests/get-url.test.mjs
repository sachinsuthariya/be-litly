import { describe, it, expect, beforeEach } from '@jest/globals';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { SNSClient, PublishCommand } from '@aws-sdk/client-sns';
import { handler } from '../src/handlers/get-url.mjs';

const ddbMock = mockClient(DynamoDBDocumentClient);
const snsMock = mockClient(SNSClient);

describe('GET /{shortCode} - getUrl handler', () => {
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

    it('returns 400 when shortCode contains invalid characters', async () => {
      const response = await handler({
        pathParameters: { shortCode: 'abc!@#' },
      });
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error).toContain('Invalid or missing shortCode');
    });

    it('returns 400 when shortCode is too short', async () => {
      const response = await handler({
        pathParameters: { shortCode: 'ab' },
      });
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error).toContain('Invalid or missing shortCode');
    });
  });

  describe('Not Found (404)', () => {
    it('returns 404 when shortCode does not exist in DynamoDB', async () => {
      ddbMock.on(GetCommand).resolves({});

      const response = await handler({
        pathParameters: { shortCode: 'nonEx1' },
      });

      expect(response.statusCode).toBe(404);
      const body = JSON.parse(response.body);
      expect(body.error).toBe('Short URL not found');

      const getCalls = ddbMock.commandCalls(GetCommand);
      expect(getCalls.length).toBe(1);
      expect(getCalls[0].args[0].input).toEqual({
        TableName: 'litly-test-urls',
        Key: { shortCode: 'nonEx1' },
        ConsistentRead: false,
      });
    });
  });

  describe('Success path (302 Redirect)', () => {
    it('returns 302 redirect with Location header when shortCode is resolved', async () => {
      const longUrl = 'https://example.com/deep/target/page';
      ddbMock.on(GetCommand).resolves({
        Item: {
          shortCode: 'abc123',
          longUrl,
          createdAt: '2026-10-07T12:00:00.000Z',
        },
      });

      const response = await handler({
        pathParameters: { shortCode: 'abc123' },
      });

      expect(response.statusCode).toBe(302);
      expect(response.headers.Location).toBe(longUrl);
      expect(response.headers['Cache-Control']).toBe('private, max-age=90');
      expect(response.body).toBe('');

      // Verify DynamoDB point lookup details
      const getCalls = ddbMock.commandCalls(GetCommand);
      expect(getCalls.length).toBe(1);
      const commandInput = getCalls[0].args[0].input;
      expect(commandInput.TableName).toBe('litly-test-urls');
      expect(commandInput.Key).toEqual({ shortCode: 'abc123' });
      expect(commandInput.ConsistentRead).toBe(false);
    });

    it('publishes URL_CLICKED telemetry event to SNS topic when configured', async () => {
      process.env.EVENT_TOPIC_ARN = 'arn:aws:sns:us-east-1:123456789012:litly-events';
      const longUrl = 'https://news.ycombinator.com';
      ddbMock.on(GetCommand).resolves({
        Item: {
          shortCode: 'news42',
          longUrl,
          userId: 'usr_creator_1',
          createdAt: '2026-10-07T10:00:00.000Z',
        },
      });
      snsMock.on(PublishCommand).resolves({ MessageId: 'msg-click-1' });

      const response = await handler({
        pathParameters: { shortCode: 'news42' },
        headers: {
          'user-agent': 'Mozilla/5.0 TestBrowser',
          referer: 'https://twitter.com',
        },
        requestContext: {
          identity: {
            sourceIp: '198.51.100.1',
          },
        },
      });

      expect(response.statusCode).toBe(302);
      expect(response.headers.Location).toBe(longUrl);

      // Verify SNS event
      const snsCalls = snsMock.commandCalls(PublishCommand);
      expect(snsCalls.length).toBe(1);
      const snsInput = snsCalls[0].args[0].input;
      expect(snsInput.TopicArn).toBe('arn:aws:sns:us-east-1:123456789012:litly-events');
      const message = JSON.parse(snsInput.Message);
      expect(message.eventType).toBe('URL_CLICKED');
      expect(message.data.shortCode).toBe('news42');
      expect(message.data.userId).toBe('usr_creator_1');
      expect(message.data.ipAddress).toBe('198.51.100.1');
      expect(message.data.userAgent).toBe('Mozilla/5.0 TestBrowser');
      expect(message.data.referrer).toBe('https://twitter.com');
      expect(snsInput.MessageAttributes.eventType.StringValue).toBe('URL_CLICKED');
    });
  });

  describe('Internal database failures (500)', () => {
    it('returns 500 without leaking database error details on unexpected failure', async () => {
      const dbError = new Error('DynamoDB connection timeout');
      ddbMock.on(GetCommand).rejects(dbError);

      const response = await handler({
        pathParameters: { shortCode: 'abc123' },
      });

      expect(response.statusCode).toBe(500);
      const body = JSON.parse(response.body);
      expect(body.error).toBe('Internal server error');
      expect(response.body).not.toContain('DynamoDB connection timeout');
    });
  });
});

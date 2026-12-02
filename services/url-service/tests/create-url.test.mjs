import { describe, it, expect, beforeEach } from '@jest/globals';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import { SNSClient, PublishCommand } from '@aws-sdk/client-sns';
import { handler } from '../src/handlers/create-url.mjs';

const ddbMock = mockClient(DynamoDBDocumentClient);
const snsMock = mockClient(SNSClient);

describe('POST /urls - createUrl handler', () => {
  beforeEach(() => {
    ddbMock.reset();
    snsMock.reset();
    process.env.URLS_TABLE = 'litly-test-urls';
    delete process.env.EVENT_TOPIC_ARN;
  });

  describe('Validation errors (400)', () => {
    it('returns 400 when event has no body', async () => {
      const response = await handler({});
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error).toBe('Missing request body');
    });

    it('returns 400 when body is not valid JSON', async () => {
      const response = await handler({ body: 'invalid-json{' });
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error).toBe('Malformed JSON payload');
    });

    it('returns 400 when longUrl is missing', async () => {
      const response = await handler({ body: JSON.stringify({}) });
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error).toBe('longUrl must be a non-empty string');
    });

    it('returns 400 when longUrl is not a valid URL', async () => {
      const response = await handler({ body: JSON.stringify({ longUrl: 'not-a-url' }) });
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error).toBe('Invalid URL format');
    });

    it('returns 400 when protocol is not http or https', async () => {
      const response = await handler({
        body: JSON.stringify({ longUrl: 'javascript:alert("exploit")' }),
      });
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error).toBe('URL must use http or https protocol');
    });

    it('rejects loopback and localhost destination URLs to protect against SSRF', async () => {
      const response = await handler({
        body: JSON.stringify({ longUrl: 'http://localhost:8080/admin' }),
      });
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error).toContain('SSRF protection');
    });

    it('rejects AWS metadata service endpoint (169.254.169.254) to protect against SSRF', async () => {
      const response = await handler({
        body: JSON.stringify({ longUrl: 'http://169.254.169.254/latest/meta-data/' }),
      });
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error).toContain('SSRF protection');
    });

    it('rejects private internal IP addresses (e.g., 10.0.0.1) to protect against SSRF', async () => {
      const response = await handler({
        body: JSON.stringify({ longUrl: 'http://10.0.0.1/internal-dashboard' }),
      });
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error).toContain('SSRF protection');
    });
  });

  describe('Success path (201)', () => {
    it('creates short code and persists to DynamoDB with condition expression', async () => {
      ddbMock.on(PutCommand).resolves({});

      const requestBody = { longUrl: 'https://google.com/search?q=serverless' };
      const response = await handler({ body: JSON.stringify(requestBody) });

      expect(response.statusCode).toBe(201);
      const body = JSON.parse(response.body);
      expect(body.shortCode).toBeDefined();
      expect(body.shortCode).toHaveLength(6);
      expect(body.longUrl).toBe('https://google.com/search?q=serverless');
      expect(body.userId).toBeUndefined();

      // Verify DynamoDB call
      const putCalls = ddbMock.commandCalls(PutCommand);
      expect(putCalls.length).toBe(1);

      const commandInput = putCalls[0].args[0].input;
      expect(commandInput.TableName).toBe('litly-test-urls');
      expect(commandInput.Item.shortCode).toBe(body.shortCode);
      expect(commandInput.Item.longUrl).toBe(body.longUrl);
      expect(commandInput.Item.createdAt).toBeDefined();
      expect(commandInput.ConditionExpression).toBe('attribute_not_exists(shortCode)');
    });

    it('stores userId from authorizer claims and publishes URL_CREATED event to SNS', async () => {
      process.env.EVENT_TOPIC_ARN = 'arn:aws:sns:us-east-1:123456789012:litly-events';
      ddbMock.on(PutCommand).resolves({});
      snsMock.on(PublishCommand).resolves({ MessageId: 'msg-1' });

      const requestBody = { longUrl: 'https://github.com' };
      const response = await handler({
        body: JSON.stringify(requestBody),
        requestContext: {
          authorizer: {
            claims: {
              sub: 'usr_auth_999',
            },
          },
        },
      });

      expect(response.statusCode).toBe(201);
      const body = JSON.parse(response.body);
      expect(body.userId).toBe('usr_auth_999');

      // Verify item has userId
      const putCalls = ddbMock.commandCalls(PutCommand);
      expect(putCalls[0].args[0].input.Item.userId).toBe('usr_auth_999');

      // Verify SNS event was published
      const snsCalls = snsMock.commandCalls(PublishCommand);
      expect(snsCalls.length).toBe(1);
      const snsInput = snsCalls[0].args[0].input;
      expect(snsInput.TopicArn).toBe('arn:aws:sns:us-east-1:123456789012:litly-events');
      const message = JSON.parse(snsInput.Message);
      expect(message.eventType).toBe('URL_CREATED');
      expect(message.data.shortCode).toBe(body.shortCode);
      expect(message.data.userId).toBe('usr_auth_999');
      expect(snsInput.MessageAttributes.eventType.StringValue).toBe('URL_CREATED');
    });

    it('handles base64-encoded request bodies correctly', async () => {
      ddbMock.on(PutCommand).resolves({});

      const payload = JSON.stringify({ longUrl: 'https://example.com' });
      const base64Body = Buffer.from(payload).toString('base64');

      const response = await handler({
        isBase64Encoded: true,
        body: base64Body,
      });

      expect(response.statusCode).toBe(201);
      const body = JSON.parse(response.body);
      expect(body.longUrl).toBe('https://example.com/');
    });
  });

  describe('Collision handling & retries', () => {
    it('retries when collision occurs and succeeds on second attempt', async () => {
      const collisionError = new Error('Conditional check failed');
      collisionError.name = 'ConditionalCheckFailedException';

      ddbMock
        .on(PutCommand)
        .rejectsOnce(collisionError)
        .resolves({});

      const response = await handler({
        body: JSON.stringify({ longUrl: 'https://example.com/retry-test' }),
      });

      expect(response.statusCode).toBe(201);
      const putCalls = ddbMock.commandCalls(PutCommand);
      expect(putCalls.length).toBe(2);

      const code1 = putCalls[0].args[0].input.Item.shortCode;
      const code2 = putCalls[1].args[0].input.Item.shortCode;
      expect(code1).not.toBe(code2);
    });

    it('returns 503 when maximum collision retries are exhausted', async () => {
      const collisionError = new Error('Conditional check failed');
      collisionError.name = 'ConditionalCheckFailedException';

      ddbMock.on(PutCommand).rejects(collisionError);

      const response = await handler({
        body: JSON.stringify({ longUrl: 'https://example.com/exhausted' }),
      });

      expect(response.statusCode).toBe(503);
      const body = JSON.parse(response.body);
      expect(body.error).toContain('Could not generate unique short code');
      expect(ddbMock.commandCalls(PutCommand).length).toBe(3);
    });
  });

  describe('Internal database failures (500)', () => {
    it('returns 500 without leaking internal error details on unexpected DynamoDB failure', async () => {
      const internalDbError = new Error('ProvisionedThroughputExceededException');
      internalDbError.name = 'ProvisionedThroughputExceededException';
      ddbMock.on(PutCommand).rejects(internalDbError);

      const response = await handler({
        body: JSON.stringify({ longUrl: 'https://example.com/db-error' }),
      });

      expect(response.statusCode).toBe(500);
      const body = JSON.parse(response.body);
      expect(body.error).toBe('Internal server error');
      expect(body.stack).toBeUndefined();
      expect(response.body).not.toContain('ProvisionedThroughputExceededException');
    });
  });
});

import { describe, it, expect, beforeEach } from '@jest/globals';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { SNSClient, PublishCommand } from '@aws-sdk/client-sns';
import { handler } from '../src/handlers/sync-user.mjs';

const ddbMock = mockClient(DynamoDBDocumentClient);
const snsMock = mockClient(SNSClient);

describe('POST /users/sync - syncUser handler', () => {
  beforeEach(() => {
    ddbMock.reset();
    snsMock.reset();
    process.env.URLS_TABLE = 'litly-test-urls';
    delete process.env.EVENT_TOPIC_ARN;
  });

  describe('Authentication Guard (401)', () => {
    it('returns 401 when request is unauthenticated', async () => {
      const response = await handler({});
      expect(response.statusCode).toBe(401);
      const body = JSON.parse(response.body);
      expect(body.error).toContain('Authentication required');
    });
  });

  describe('Success path (201 New User & 200 Existing User)', () => {
    it('creates new profile and publishes USER_REGISTERED event to SNS', async () => {
      process.env.EVENT_TOPIC_ARN = 'arn:aws:sns:us-east-1:123456789012:litly-events';
      ddbMock.on(GetCommand).resolves({}); // profile does not exist
      ddbMock.on(PutCommand).resolves({});
      snsMock.on(PublishCommand).resolves({ MessageId: 'msg-user-1' });

      const response = await handler({
        requestContext: {
          authorizer: {
            claims: {
              sub: 'usr_cognito_42',
              email: 'alice@lit.ly',
              name: 'Alice',
            },
          },
        },
      });

      expect(response.statusCode).toBe(201);
      const body = JSON.parse(response.body);
      expect(body.isNew).toBe(true);
      expect(body.profile.userId).toBe('usr_cognito_42');
      expect(body.profile.shortCode).toBe('USER#usr_cognito_42');
      expect(body.profile.tier).toBe('free');
      expect(body.profile.maxUrlsAllowed).toBe(100);

      // Verify PutCommand
      const putCalls = ddbMock.commandCalls(PutCommand);
      expect(putCalls.length).toBe(1);
      expect(putCalls[0].args[0].input.Item.userId).toBe('usr_cognito_42');

      // Verify SNS event
      const snsCalls = snsMock.commandCalls(PublishCommand);
      expect(snsCalls.length).toBe(1);
      const message = JSON.parse(snsCalls[0].args[0].input.Message);
      expect(message.eventType).toBe('USER_REGISTERED');
      expect(message.data.userId).toBe('usr_cognito_42');
      expect(message.data.email).toBe('alice@lit.ly');
    });

    it('returns existing profile without duplicating when already synced', async () => {
      const existingProfile = {
        shortCode: 'USER#usr_existing_1',
        userId: 'usr_existing_1',
        email: 'bob@lit.ly',
        tier: 'pro',
      };
      ddbMock.on(GetCommand).resolves({ Item: existingProfile });

      const response = await handler({
        headers: { 'x-user-id': 'usr_existing_1' },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.isNew).toBe(false);
      expect(body.profile.userId).toBe('usr_existing_1');
      expect(body.profile.tier).toBe('pro');

      // Ensure no PutCommand or SNS publish happened
      expect(ddbMock.commandCalls(PutCommand).length).toBe(0);
      expect(snsMock.commandCalls(PublishCommand).length).toBe(0);
    });
  });

  describe('Internal database failures (500)', () => {
    it('returns 500 when database check fails', async () => {
      ddbMock.on(GetCommand).rejects(new Error('DynamoDB timeout'));

      const response = await handler({
        headers: { 'x-user-id': 'usr_fail' },
      });

      expect(response.statusCode).toBe(500);
      const body = JSON.parse(response.body);
      expect(body.error).toBe('Internal server error');
    });
  });
});


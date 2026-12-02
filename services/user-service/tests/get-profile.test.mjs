import { describe, it, expect, beforeEach } from '@jest/globals';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { handler } from '../src/handlers/get-profile.mjs';

const ddbMock = mockClient(DynamoDBDocumentClient);

describe('GET /users/me - getProfile handler', () => {
  beforeEach(() => {
    ddbMock.reset();
    process.env.URLS_TABLE = 'litly-test-urls';
  });

  describe('Authentication Guard (401)', () => {
    it('returns 401 when request is unauthenticated', async () => {
      const response = await handler({});
      expect(response.statusCode).toBe(401);
      const body = JSON.parse(response.body);
      expect(body.error).toContain('Authentication required');
    });
  });

  describe('Not Found (404)', () => {
    it('returns 404 when profile is not found', async () => {
      ddbMock.on(GetCommand).resolves({});

      const response = await handler({
        headers: { 'x-user-id': 'usr_unknown' },
      });

      expect(response.statusCode).toBe(404);
      const body = JSON.parse(response.body);
      expect(body.error).toContain('User profile not found');
    });
  });

  describe('Success path (200)', () => {
    it('returns user profile successfully when present', async () => {
      const mockProfile = {
        shortCode: 'USER#usr_123',
        userId: 'usr_123',
        email: 'alice@lit.ly',
        tier: 'free',
        maxUrlsAllowed: 100,
      };
      ddbMock.on(GetCommand).resolves({ Item: mockProfile });

      const response = await handler({
        requestContext: {
          authorizer: {
            claims: {
              sub: 'usr_123',
            },
          },
        },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.profile.userId).toBe('usr_123');
      expect(body.profile.tier).toBe('free');

      const getCalls = ddbMock.commandCalls(GetCommand);
      expect(getCalls.length).toBe(1);
      expect(getCalls[0].args[0].input.Key).toEqual({ shortCode: 'USER#usr_123' });
    });
  });

  describe('Internal database failures (500)', () => {
    it('returns 500 without leaking database details on failure', async () => {
      ddbMock.on(GetCommand).rejects(new Error('DynamoDB internal error'));

      const response = await handler({
        headers: { 'x-user-id': 'usr_123' },
      });

      expect(response.statusCode).toBe(500);
      const body = JSON.parse(response.body);
      expect(body.error).toBe('Internal server error');
    });
  });
});


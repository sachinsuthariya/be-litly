import { describe, it, expect, beforeEach } from '@jest/globals';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { handler } from '../src/handlers/list-user-urls.mjs';

const ddbMock = mockClient(DynamoDBDocumentClient);

describe('GET /users/me/urls - listUserUrls handler', () => {
  beforeEach(() => {
    ddbMock.reset();
    process.env.URLS_TABLE = 'litly-test-urls';
  });

  describe('Authentication Guard (401)', () => {
    it('returns 401 when no user identity is provided', async () => {
      const response = await handler({});
      expect(response.statusCode).toBe(401);
      const body = JSON.parse(response.body);
      expect(body.error).toContain('Authentication required');
    });
  });

  describe('Validation errors (400)', () => {
    it('returns 400 when limit is invalid', async () => {
      const response = await handler({
        headers: { 'x-user-id': 'usr_100' },
        queryStringParameters: { limit: '0' },
      });
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error).toContain('limit must be a positive integer');
    });

    it('returns 400 when nextToken is malformed', async () => {
      const response = await handler({
        headers: { 'x-user-id': 'usr_100' },
        queryStringParameters: { nextToken: 'invalid-not-json' },
      });
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error).toBe('Invalid nextToken parameter');
    });
  });

  describe('Success path (200 Query on GSI)', () => {
    it('queries UserUrlsIndex for authenticated user from claims', async () => {
      const mockItems = [
        { shortCode: 'linkA', longUrl: 'https://siteA.com', userId: 'usr_sub_123', createdAt: '2026-10-07T12:00:00Z' },
        { shortCode: 'linkB', longUrl: 'https://siteB.com', userId: 'usr_sub_123', createdAt: '2026-10-07T11:00:00Z' },
      ];

      ddbMock.on(QueryCommand).resolves({
        Items: mockItems,
      });

      const response = await handler({
        requestContext: {
          authorizer: {
            claims: {
              sub: 'usr_sub_123',
            },
          },
        },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.items).toHaveLength(2);
      expect(body.count).toBe(2);
      expect(body.nextToken).toBeNull();

      const queryCalls = ddbMock.commandCalls(QueryCommand);
      expect(queryCalls.length).toBe(1);
      const input = queryCalls[0].args[0].input;
      expect(input.TableName).toBe('litly-test-urls');
      expect(input.IndexName).toBe('UserUrlsIndex');
      expect(input.KeyConditionExpression).toBe('userId = :uid');
      expect(input.ExpressionAttributeValues).toEqual({ ':uid': 'usr_sub_123' });
      expect(input.ScanIndexForward).toBe(false); // Descending (newest first)
      expect(input.Limit).toBe(20);
    });

    it('handles pagination cursor with nextToken', async () => {
      const startKey = { userId: 'usr_100', createdAt: '2026-10-07T10:00:00Z', shortCode: 'linkB' };
      const nextToken = Buffer.from(JSON.stringify(startKey)).toString('base64');

      ddbMock.on(QueryCommand).resolves({
        Items: [{ shortCode: 'linkC' }],
        LastEvaluatedKey: { userId: 'usr_100', createdAt: '2026-10-07T09:00:00Z', shortCode: 'linkC' },
      });

      const response = await handler({
        headers: { 'x-user-id': 'usr_100' },
        queryStringParameters: { nextToken, limit: '10' },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.nextToken).toBeDefined();

      const queryCalls = ddbMock.commandCalls(QueryCommand);
      expect(queryCalls[0].args[0].input.ExclusiveStartKey).toEqual(startKey);
      expect(queryCalls[0].args[0].input.Limit).toBe(10);
    });
  });

  describe('Internal database failures (500)', () => {
    it('returns 500 without leaking database details on failure', async () => {
      ddbMock.on(QueryCommand).rejects(new Error('DynamoDB internal error'));

      const response = await handler({
        headers: { 'x-user-id': 'usr_100' },
      });

      expect(response.statusCode).toBe(500);
      const body = JSON.parse(response.body);
      expect(body.error).toBe('Internal server error');
    });
  });
});


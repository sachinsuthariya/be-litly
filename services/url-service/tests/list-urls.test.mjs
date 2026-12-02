import { describe, it, expect, beforeEach } from '@jest/globals';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { handler } from '../src/handlers/list-urls.mjs';

const ddbMock = mockClient(DynamoDBDocumentClient);

describe('GET /urls - listUrls handler', () => {
  beforeEach(() => {
    ddbMock.reset();
    process.env.URLS_TABLE = 'litly-test-urls';
  });

  describe('Validation errors (400)', () => {
    it('returns 400 when limit is not a positive number', async () => {
      const response = await handler({
        queryStringParameters: { limit: 'abc' },
      });
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error).toContain('limit must be a positive integer');
    });

    it('returns 400 when limit is less than 1', async () => {
      const response = await handler({
        queryStringParameters: { limit: '0' },
      });
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error).toContain('limit must be a positive integer');
    });

    it('returns 400 when nextToken is malformed', async () => {
      const response = await handler({
        queryStringParameters: { nextToken: 'invalid-not-base64-json' },
      });
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error).toBe('Invalid nextToken parameter');
    });
  });

  describe('Success path (200)', () => {
    it('returns items with default limit of 20 and nextToken null when on last page', async () => {
      const mockItems = [
        { shortCode: 'link1', longUrl: 'https://site1.com', createdAt: '2026-10-07T10:00:00.000Z' },
        { shortCode: 'link2', longUrl: 'https://site2.com', createdAt: '2026-10-07T10:05:00.000Z' },
      ];

      ddbMock.on(ScanCommand).resolves({
        Items: mockItems,
      });

      const response = await handler({});

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.items).toHaveLength(2);
      expect(body.count).toBe(2);
      expect(body.nextToken).toBeNull();

      const scanCalls = ddbMock.commandCalls(ScanCommand);
      expect(scanCalls.length).toBe(1);
      expect(scanCalls[0].args[0].input.Limit).toBe(20);
      expect(scanCalls[0].args[0].input.ExclusiveStartKey).toBeUndefined();
    });

    it('clamps limit to maximum of 50', async () => {
      ddbMock.on(ScanCommand).resolves({ Items: [] });

      const response = await handler({
        queryStringParameters: { limit: '999' },
      });

      expect(response.statusCode).toBe(200);
      const scanCalls = ddbMock.commandCalls(ScanCommand);
      expect(scanCalls[0].args[0].input.Limit).toBe(50);
    });

    it('encodes LastEvaluatedKey into nextToken cursor', async () => {
      const lastKey = { shortCode: 'link2' };
      ddbMock.on(ScanCommand).resolves({
        Items: [{ shortCode: 'link1' }, { shortCode: 'link2' }],
        LastEvaluatedKey: lastKey,
      });

      const response = await handler({
        queryStringParameters: { limit: '2' },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.nextToken).toBeDefined();

      // Verify nextToken decodes back to the lastEvaluatedKey
      const decoded = JSON.parse(Buffer.from(body.nextToken, 'base64').toString('utf8'));
      expect(decoded).toEqual(lastKey);
    });

    it('decodes nextToken and passes ExclusiveStartKey to DynamoDB', async () => {
      const startKey = { shortCode: 'link2' };
      const nextToken = Buffer.from(JSON.stringify(startKey)).toString('base64');

      ddbMock.on(ScanCommand).resolves({
        Items: [{ shortCode: 'link3' }],
      });

      const response = await handler({
        queryStringParameters: { nextToken },
      });

      expect(response.statusCode).toBe(200);
      const scanCalls = ddbMock.commandCalls(ScanCommand);
      expect(scanCalls[0].args[0].input.ExclusiveStartKey).toEqual(startKey);
    });
  });

  describe('Internal database failures (500)', () => {
    it('returns 500 without leaking error details on unexpected DynamoDB failure', async () => {
      ddbMock.on(ScanCommand).rejects(new Error('ProvisionedThroughputExceededException'));

      const response = await handler({});

      expect(response.statusCode).toBe(500);
      const body = JSON.parse(response.body);
      expect(body.error).toBe('Internal server error');
      expect(response.body).not.toContain('ProvisionedThroughputExceededException');
    });
  });
});


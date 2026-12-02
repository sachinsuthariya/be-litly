import { describe, it, expect, beforeEach } from '@jest/globals';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { handler } from '../src/handlers/get-analytics.mjs';

const ddbMock = mockClient(DynamoDBDocumentClient);

describe('GET /urls/{shortCode}/analytics - getAnalytics handler', () => {
  beforeEach(() => {
    ddbMock.reset();
    process.env.URLS_TABLE = 'litly-test-urls';
  });

  describe('Validation errors (400)', () => {
    it('returns 400 when shortCode is missing or invalid', async () => {
      const response = await handler({});
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error).toContain('Invalid or missing shortCode');
    });

    it('returns 400 when shortCode has invalid symbols', async () => {
      const response = await handler({
        pathParameters: { shortCode: 'bad$#%' },
      });
      expect(response.statusCode).toBe(400);
    });
  });

  describe('Not Found (404)', () => {
    it('returns 404 when shortCode does not exist', async () => {
      ddbMock.on(GetCommand).resolves({});

      const response = await handler({
        pathParameters: { shortCode: 'unknown1' },
      });

      expect(response.statusCode).toBe(404);
      const body = JSON.parse(response.body);
      expect(body.error).toBe('Short URL not found');
    });
  });

  describe('Success path (200)', () => {
    it('returns formatted analytics counters with device and country breakdowns', async () => {
      ddbMock.on(GetCommand).resolves({
        Item: {
          shortCode: 'abc123',
          longUrl: 'https://example.com/target',
          createdAt: '2026-10-07T10:00:00Z',
          totalClicks: 142,
          dev_mobile: 90,
          dev_desktop: 52,
          geo_US: 80,
          geo_IN: 40,
          geo_DE: 22,
        },
      });

      const response = await handler({
        pathParameters: { shortCode: 'abc123' },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.shortCode).toBe('abc123');
      expect(body.totalClicks).toBe(142);
      expect(body.devices).toEqual({
        mobile: 90,
        desktop: 52,
      });
      expect(body.countries).toEqual({
        US: 80,
        IN: 40,
        DE: 22,
      });
    });
  });

  describe('Internal database failures (500)', () => {
    it('returns 500 without leaking error details on failure', async () => {
      ddbMock.on(GetCommand).rejects(new Error('Internal DynamoDB fault'));

      const response = await handler({
        pathParameters: { shortCode: 'abc123' },
      });

      expect(response.statusCode).toBe(500);
      const body = JSON.parse(response.body);
      expect(body.error).toBe('Internal server error');
    });
  });
});


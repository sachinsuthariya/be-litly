import { describe, it, expect, beforeEach } from '@jest/globals';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { handler, determineDevice } from '../src/handlers/click-consumer.mjs';

const ddbMock = mockClient(DynamoDBDocumentClient);

describe('Analytics click-consumer SQS worker', () => {
  beforeEach(() => {
    ddbMock.reset();
    process.env.URLS_TABLE = 'litly-test-urls';
  });

  describe('Device Detection Helper', () => {
    it('identifies mobile devices correctly', () => {
      expect(determineDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 14_0)')).toBe('mobile');
      expect(determineDevice('Mozilla/5.0 (Linux; Android 10; SM-A205U)')).toBe('mobile');
    });

    it('identifies tablets correctly', () => {
      expect(determineDevice('Mozilla/5.0 (iPad; CPU OS 12_2)')).toBe('tablet');
    });

    it('identifies desktop devices correctly', () => {
      expect(determineDevice('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe('desktop');
      expect(determineDevice('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('desktop');
    });

    it('defaults to other for unknown/empty user agents', () => {
      expect(determineDevice('')).toBe('other');
      expect(determineDevice(null)).toBe('other');
    });
  });

  describe('SQS Batch Consumption & DynamoDB Atomic Update', () => {
    it('processes SNS-over-SQS record and increments atomic counters', async () => {
      ddbMock.on(UpdateCommand).resolves({});

      const sqsEvent = {
        Records: [
          {
            messageId: 'msg-1',
            body: JSON.stringify({
              Type: 'Notification',
              Message: JSON.stringify({
                eventType: 'URL_CLICKED',
                data: {
                  shortCode: 'abc123',
                  country: 'US',
                  device: 'mobile',
                },
              }),
            }),
          },
        ],
      };

      const result = await handler(sqsEvent);
      expect(result.batchItemFailures).toEqual([]);

      const updateCalls = ddbMock.commandCalls(UpdateCommand);
      expect(updateCalls.length).toBe(1);

      const input = updateCalls[0].args[0].input;
      expect(input.TableName).toBe('litly-test-urls');
      expect(input.Key).toEqual({ shortCode: 'abc123' });
      expect(input.UpdateExpression).toBe('ADD totalClicks :one, #dev :one, #geo :one');
      expect(input.ExpressionAttributeNames['#dev']).toBe('dev_mobile');
      expect(input.ExpressionAttributeNames['#geo']).toBe('geo_US');
      expect(input.ExpressionAttributeValues[':one']).toBe(1);
    });

    it('derives device category from userAgent when device is omitted', async () => {
      ddbMock.on(UpdateCommand).resolves({});

      const sqsEvent = {
        Records: [
          {
            messageId: 'msg-2',
            body: JSON.stringify({
              eventType: 'URL_CLICKED',
              data: {
                shortCode: 'desk99',
                userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
                country: 'IN',
              },
            }),
          },
        ],
      };

      const result = await handler(sqsEvent);
      expect(result.batchItemFailures).toEqual([]);

      const updateCalls = ddbMock.commandCalls(UpdateCommand);
      expect(updateCalls.length).toBe(1);

      const input = updateCalls[0].args[0].input;
      expect(input.ExpressionAttributeNames['#dev']).toBe('dev_desktop');
      expect(input.ExpressionAttributeNames['#geo']).toBe('geo_IN');
    });

    it('reports batch item failure when DynamoDB update throws an error', async () => {
      ddbMock.on(UpdateCommand).rejects(new Error('DynamoDB write throttle'));

      const sqsEvent = {
        Records: [
          {
            messageId: 'msg-fail',
            body: JSON.stringify({
              data: { shortCode: 'linkFail' },
            }),
          },
        ],
      };

      const result = await handler(sqsEvent);
      expect(result.batchItemFailures).toEqual([{ itemIdentifier: 'msg-fail' }]);
    });
  });
});
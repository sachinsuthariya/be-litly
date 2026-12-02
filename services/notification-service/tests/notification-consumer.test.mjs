import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import { handler } from '../src/handlers/notification-consumer.mjs';
import { setNotificationProvider } from '../src/providers/notification-provider.mjs';

const ddbMock = mockClient(DynamoDBDocumentClient);

describe('Notification Service - notification-consumer handler', () => {
  let mockProvider;

  beforeEach(() => {
    ddbMock.reset();
    process.env.URLS_TABLE = 'litly-urls-test';

    mockProvider = {
      sendEmail: jest.fn().mockResolvedValue({
        messageId: 'mock-msg-123',
        status: 'SENT'
      })
    };
    setNotificationProvider(mockProvider);
  });

  const createSqsRecord = (messageId, eventType, payload) => ({
    messageId,
    body: JSON.stringify({
      Message: JSON.stringify({
        eventType,
        ...payload
      }),
      MessageAttributes: {
        eventType: { Type: 'String', Value: eventType }
      }
    })
  });

  it('dispatches welcome email for USER_REGISTERED event and records idempotency marker', async () => {
    ddbMock.on(PutCommand).resolves({});

    const record = createSqsRecord('sqs-msg-1', 'USER_REGISTERED', {
      userId: 'usr-100',
      email: 'alex@example.com',
      name: 'Alex Rivera'
    });

    const result = await handler({ Records: [record] });

    expect(result.batchItemFailures).toEqual([]);
    expect(mockProvider.sendEmail).toHaveBeenCalledTimes(1);
    expect(mockProvider.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'alex@example.com',
        subject: 'Welcome to Litly!'
      })
    );

    // Verify idempotency record written to DynamoDB
    const putCalls = ddbMock.commandCalls(PutCommand);
    expect(putCalls.length).toBe(1);
    expect(putCalls[0].args[0].input.Item.shortCode).toBe('IDEMP#sqs-msg-1');
  });

  it('dispatches security alert for URL_DELETED event', async () => {
    ddbMock.on(PutCommand).resolves({});

    const record = createSqsRecord('sqs-msg-2', 'URL_DELETED', {
      shortCode: 'del123',
      email: 'owner@example.com',
      longUrl: 'https://example.com'
    });

    const result = await handler({ Records: [record] });

    expect(result.batchItemFailures).toEqual([]);
    expect(mockProvider.sendEmail).toHaveBeenCalledTimes(1);
    expect(mockProvider.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'owner@example.com',
        subject: 'Security Alert: Short URL Deleted'
      })
    );
  });

  it('gracefully skips duplicate event when idempotency marker exists', async () => {
    // Simulate DynamoDB conditional check failure (already processed)
    const condFailedErr = new Error('The conditional request failed');
    condFailedErr.name = 'ConditionalCheckFailedException';
    ddbMock.on(PutCommand).rejects(condFailedErr);

    const record = createSqsRecord('sqs-msg-duplicate', 'USER_REGISTERED', {
      userId: 'usr-dup',
      email: 'dup@example.com'
    });

    const result = await handler({ Records: [record] });

    // Must acknowledge (no failure) but NOT send email
    expect(result.batchItemFailures).toEqual([]);
    expect(mockProvider.sendEmail).not.toHaveBeenCalled();
  });

  it('returns partial batch failure when email provider fails', async () => {
    ddbMock.on(PutCommand).resolves({});
    mockProvider.sendEmail.mockRejectedValue(new Error('SES Connection Timeout'));

    const record = createSqsRecord('sqs-msg-err', 'USER_REGISTERED', {
      userId: 'usr-err',
      email: 'err@example.com'
    });

    const result = await handler({ Records: [record] });

    expect(result.batchItemFailures).toEqual([
      { itemIdentifier: 'sqs-msg-err' }
    ]);
  });

  it('handles mixed batch of success, duplicate, and failed records', async () => {
    ddbMock
      .on(PutCommand)
      .resolvesOnce({}) // 1st record succeeds
      .rejectsOnce(Object.assign(new Error(), { name: 'ConditionalCheckFailedException' })) // 2nd is duplicate
      .rejectsOnce(new Error('DynamoDB 500 error')); // 3rd has storage failure

    const rec1 = createSqsRecord('rec-success', 'USER_REGISTERED', { email: 's@ex.com' });
    const rec2 = createSqsRecord('rec-duplicate', 'USER_REGISTERED', { email: 'd@ex.com' });
    const rec3 = createSqsRecord('rec-fail', 'USER_REGISTERED', { email: 'f@ex.com' });

    const result = await handler({ Records: [rec1, rec2, rec3] });

    expect(result.batchItemFailures).toEqual([
      { itemIdentifier: 'rec-fail' }
    ]);
    expect(mockProvider.sendEmail).toHaveBeenCalledTimes(1);
  });
});
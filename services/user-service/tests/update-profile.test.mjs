import { describe, it, expect, beforeEach } from '@jest/globals';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { handler } from '../src/handlers/update-profile.mjs';

const ddbMock = mockClient(DynamoDBDocumentClient);

describe('PATCH /users/me - updateProfile handler', () => {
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

  describe('Validation errors (400)', () => {
    it('returns 400 when body is missing', async () => {
      const response = await handler({
        headers: { 'x-user-id': 'usr_123' },
      });
      expect(response.statusCode).toBe(400);
    });

    it('returns 400 when no valid update attributes are provided', async () => {
      const response = await handler({
        headers: { 'x-user-id': 'usr_123' },
        body: JSON.stringify({ unknownField: 'foo' }),
      });
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error).toContain('No valid fields');
    });
  });

  describe('Success path (200)', () => {
    it('updates notificationsEnabled and name successfully', async () => {
      const updatedProfile = {
        shortCode: 'USER#usr_123',
        name: 'Alice Updated',
        notificationsEnabled: false,
      };
      ddbMock.on(UpdateCommand).resolves({ Attributes: updatedProfile });

      const response = await handler({
        headers: { 'x-user-id': 'usr_123' },
        body: JSON.stringify({
          name: 'Alice Updated',
          notificationsEnabled: false,
        }),
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.message).toContain('Profile updated successfully');
      expect(body.profile.name).toBe('Alice Updated');

      const updateCalls = ddbMock.commandCalls(UpdateCommand);
      expect(updateCalls.length).toBe(1);
      const input = updateCalls[0].args[0].input;
      expect(input.Key).toEqual({ shortCode: 'USER#usr_123' });
      expect(input.ConditionExpression).toBe('attribute_exists(shortCode)');
    });
  });

  describe('Not Found (404)', () => {
    it('returns 404 when profile does not exist', async () => {
      const condError = new Error('ConditionalCheckFailedException');
      condError.name = 'ConditionalCheckFailedException';
      ddbMock.on(UpdateCommand).rejects(condError);

      const response = await handler({
        headers: { 'x-user-id': 'usr_missing' },
        body: JSON.stringify({ name: 'Bob' }),
      });

      expect(response.statusCode).toBe(404);
      const body = JSON.parse(response.body);
      expect(body.error).toContain('User profile not found');
    });
  });

  describe('Internal database failures (500)', () => {
    it('returns 500 without leaking database details on failure', async () => {
      ddbMock.on(UpdateCommand).rejects(new Error('Internal DynamoDB fault'));

      const response = await handler({
        headers: { 'x-user-id': 'usr_123' },
        body: JSON.stringify({ name: 'Bob' }),
      });

      expect(response.statusCode).toBe(500);
      const body = JSON.parse(response.body);
      expect(body.error).toBe('Internal server error');
    });
  });
});


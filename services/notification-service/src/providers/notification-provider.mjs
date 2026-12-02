/**
 * Notification Provider Abstraction
 * Decouples domain notification events from concrete transport mechanisms (SES, SendGrid, Webhooks).
 */

export class ConsoleNotificationProvider {
  /**
   * Dispatches an email notification.
   * In local/test environments, logs the formatted email.
   * In production with SES, this can be swapped with SesNotificationProvider.
   *
   * @param {Object} params
   * @param {string} params.to - Recipient email address
   * @param {string} params.subject - Email subject
   * @param {string} params.body - Email text content
   * @returns {Promise<{ messageId: string, status: string }>}
   */
  async sendEmail({ to, subject, body }) {
    if (!to || !subject) {
      throw new Error('Email recipient and subject are required');
    }

    const messageId = `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    console.info(`[NotificationProvider] Dispatched email to ${to}: "${subject}" (id: ${messageId})`);

    return {
      messageId,
      status: 'SENT',
      recipient: to,
      subject,
      dispatchedAt: new Date().toISOString()
    };
  }
}

let activeProvider = new ConsoleNotificationProvider();

/**
 * Returns the currently active notification provider.
 */
export const getNotificationProvider = () => activeProvider;

/**
 * Overrides the active notification provider (useful for unit tests and provider substitution).
 * @param {Object} provider
 */
export const setNotificationProvider = (provider) => {
  activeProvider = provider;
};


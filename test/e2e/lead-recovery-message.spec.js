import { expect, test } from '@playwright/test';
import { installMocks } from './support/inbox-vez-mock.js';
import { threadOf } from './support/inbox-vez-fixtures.js';

test('the Inbox identifies the follow-up separately from ordinary agent messages', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installMocks(
    page,
    {},
    {
      thread(item) {
        const messages = threadOf(item);
        const at = item.lastMessage.occurredAt;
        return [
          ...messages,
          {
            id: 'ordinary-agent-reply',
            direction: 'outbound',
            authorKind: 'assistant',
            type: 'text',
            preview: 'Quantas camisetas você precisa?',
            status: 'sent',
            occurredAt: at,
          },
          {
            id: 'recovery-agent-reply',
            direction: 'outbound',
            authorKind: 'assistant',
            origin: 'lead_recovery',
            type: 'template',
            preview: 'Oi! Você quer conversar sobre o pedido de camisetas?',
            status: 'sent',
            deliveryStatus: 'delivered',
            occurredAt: at,
          },
        ];
      },
    },
  );
  await page.goto('/inbox/r-joao');
  const thread = page.getByRole('list', { name: 'Histórico da conversa' });
  const recovery = thread.locator('[data-message-id="recovery-agent-reply"]');
  await expect(recovery).toHaveAttribute('data-from', 'agente');
  await expect(recovery).toContainText('Retomada do agente');
  await expect(recovery).toContainText('o pedido de camisetas');
  await expect(
    thread.getByText('Retomada do agente', { exact: true }),
  ).toHaveCount(1);
});

import { openAppKeyboard, tg, tgCall, WEBAPP_URL } from '../_shared/telegramServer.ts';
import { unpinFailureKind } from '../_shared/responsibilities.ts';

/**
 * Обгортки Bot API для відповідальностей. tg() ніколи не кидає і повертає null при збої,
 * тож і ці функції лише повідомляють результат — зміни в базі від них не залежать.
 */

/** HTML-повідомлення; з кнопкою застосунку, якщо withApp і TELEGRAM_WEBAPP_URL задано. Повертає message_id або null. */
export async function sendHtml(chatId: number, html: string, withApp = false): Promise<number | null> {
  const payload: Record<string, unknown> = { chat_id: chatId, text: html, parse_mode: 'HTML', disable_web_page_preview: true };
  if (withApp && WEBAPP_URL) payload.reply_markup = openAppKeyboard();
  const res = await tg<{ message_id?: number }>('sendMessage', payload);
  return typeof res?.message_id === 'number' ? res.message_id : null;
}

/** Закріпити без звуку (у приватному чаті з ботом). */
export async function pin(chatId: number, messageId: number): Promise<boolean> {
  return (await tg('pinChatMessage', { chat_id: chatId, message_id: messageId, disable_notification: true })) !== null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Відкріпити конкретне повідомлення. true — його більше немає серед закріплених
 * (відкріпили або Telegram каже, що воно вже не закріплене чи видалене).
 * Тимчасовий збій (мережа, 429, 5xx) пробуємо ще раз приблизно через секунду.
 */
export async function unpin(chatId: number, messageId: number): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    const r = await tgCall('unpinChatMessage', { chat_id: chatId, message_id: messageId });
    if (r.ok) return true;
    const kind = unpinFailureKind(r.code, r.description);
    if (kind === 'gone') return true;
    if (kind === 'fatal' || attempt >= 1) return false;
    await sleep(Math.min(3, r.retryAfter ?? 1) * 1000);
  }
}

/** Надіслати й закріпити. Повертає id надісланого повідомлення (навіть якщо закріпити не вдалося) або null. */
export async function sendPinned(chatId: number, html: string): Promise<number | null> {
  const id = await sendHtml(chatId, html, true);
  if (id !== null) await pin(chatId, id);
  return id;
}

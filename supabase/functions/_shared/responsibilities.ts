import { escapeHtml } from './telegramCore.ts';

/**
 * Відповідальності супроводу на зміні: чисті помічники функції `responsibilities`
 * (нормалізація тексту, тексти повідомлень бота, київська година нагадувань, групування).
 * Без звернень до бази чи Bot API, тож усе перевіряється юніт-тестами.
 */

export type StaffKind = 'supervisor' | 'duckling' | 'doctor';
export type PickKind = 'supervisor' | 'duckling';

export interface Item {
  id: string;
  shift_id: string;
  staff_user_id: string;
  text: string;
  full_name: string;
  kind: StaffKind;
  has_telegram: boolean;
  created_at: string;
  updated_at: string;
}

export interface Person {
  user_id: string;
  full_name: string;
  kind: PickKind;
  teams: number[];
  has_telegram: boolean;
}

export const TEXT_MAX = 1000;
export const KYIV_TZ = 'Europe/Kyiv';
/** Години нагадувань за Києвом. */
export const REMINDER_HOURS: readonly number[] = [9, 14, 19];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);

/**
 * Вільний текст відповідальності: NFC, переноси рядків лише \n, без керівних символів,
 * обрізаний; 1..1000 символів (рахуємо кодові точки, як char_length у Postgres). Інакше null.
 */
export function normalizeText(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    // deno-lint-ignore no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
  const len = [...s].length;
  return len >= 1 && len <= TEXT_MAX ? s : null;
}

/** Дата (YYYY-MM-DD) і година (0..23) за Києвом; літній час враховує Intl. */
export function kyivParts(now: Date): { date: string; hour: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: KYIV_TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return { date: `${get('year')}-${get('month')}-${get('day')}`, hour: Number(get('hour')) % 24 };
}

/** Ключ слоту нагадування «YYYY-MM-DD-HH» (Київ) або null, якщо зараз не година нагадувань. */
export function reminderSlot(now: Date): string | null {
  const { date, hour } = kyivParts(now);
  if (!REMINDER_HOURS.includes(hour)) return null;
  return `${date}-${String(hour).padStart(2, '0')}`;
}

const shiftLine = (shiftName: string) => `Зміна: <b>${escapeHtml(shiftName || 'без назви')}</b>`;

/** Нова відповідальність (закріплюється). */
export function assignedMessage(shiftName: string, text: string): string {
  return ['📌 <b>Вам назначено відповідальність</b>', shiftLine(shiftName), '', escapeHtml(text)].join('\n');
}

/** Текст відповідальності змінено (нове повідомлення закріплюється замість старого). */
export function editedMessage(shiftName: string, text: string): string {
  return ['✏️ <b>Відповідальність змінено</b>', shiftLine(shiftName), '', escapeHtml(text)].join('\n');
}

/** Відповідальність передали іншій людині (не закріплюється). */
export function transferredMessage(shiftName: string, text: string): string {
  return [
    '↪️ <b>Відповідальність передано іншій людині</b>', shiftLine(shiftName), '', escapeHtml(text), '',
    'Ви більше за це не відповідаєте.',
  ].join('\n');
}

/** Відповідальність знято (не закріплюється). */
export function removedMessage(shiftName: string, text: string): string {
  return [
    '❌ <b>Відповідальність знято</b>', shiftLine(shiftName), '', `<s>${escapeHtml(text)}</s>`, '',
    'Ви більше за це не відповідаєте.',
  ].join('\n');
}

/** Скільки «сирих» символів тексту вміщаємо в одне нагадування (ліміт Telegram — 4096). */
export const REMINDER_TEXT_BUDGET = 3500;

/** Нагадування з усіма відповідальностями людини на зміні (не закріплюється). */
export function reminderMessage(shiftName: string, texts: string[]): string {
  const lines = ['⏰ <b>Нагадування: Ваші відповідальності</b>', shiftLine(shiftName), ''];
  let used = 0;
  let shown = 0;
  for (const t of texts) {
    const len = [...t].length;
    if (shown > 0 && used + len > REMINDER_TEXT_BUDGET) break;
    lines.push(`• ${escapeHtml(t)}`);
    used += len;
    shown++;
  }
  const rest = texts.length - shown;
  if (rest > 0) lines.push(`…і ще ${rest} — усе видно в застосунку.`);
  return lines.join('\n');
}

export interface ReminderRow { staff_user_id: string; shift_id: string; text: string; created_at: string }
export interface ReminderMessage { chatId: number; staffUserId: string; shiftId: string; shiftName: string; texts: string[] }

/** Ключ пари (зміна, людина) для множини призначень на зміну. */
export const assignmentKey = (shiftId: string, userId: string) => `${shiftId}|${userId}`;

/**
 * Одне нагадування на пару (людина, зміна) з усіма її відповідальностями в порядку створення.
 * Лише для людей з активним Telegram (chatByUser), для змін зі списку (shiftNames)
 * і, якщо задано assigned, лише для людей, які досі призначені на цю зміну (ключі assignmentKey).
 */
export function groupReminders(
  rows: ReminderRow[],
  chatByUser: Map<string, number>,
  shiftNames: Map<string, string>,
  assigned?: Set<string>,
): ReminderMessage[] {
  const sorted = [...rows].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const byKey = new Map<string, ReminderMessage>();
  for (const r of sorted) {
    const chatId = chatByUser.get(r.staff_user_id);
    if (!chatId || !shiftNames.has(r.shift_id)) continue;
    if (assigned && !assigned.has(assignmentKey(r.shift_id, r.staff_user_id))) continue;
    const key = `${r.staff_user_id}|${r.shift_id}`;
    let msg = byKey.get(key);
    if (!msg) {
      msg = { chatId, staffUserId: r.staff_user_id, shiftId: r.shift_id, shiftName: shiftNames.get(r.shift_id) ?? '', texts: [] };
      byKey.set(key, msg);
    }
    msg.texts.push(r.text);
  }
  return [...byKey.values()];
}

/**
 * Як трактувати помилку unpinChatMessage:
 * gone — повідомлення вже не закріплене або видалене (це успіх);
 * fatal — повтор не допоможе (бота заблоковано, чат не знайдено);
 * retry — тимчасовий збій (мережа, 429, 5xx).
 */
export function unpinFailureKind(code: number | null, description: string): 'gone' | 'fatal' | 'retry' {
  if (code === 400 && /message (to unpin )?not found|not pinned|message_id_invalid/i.test(description)) return 'gone';
  if (code === 400 || code === 401 || code === 403 || code === 404) return 'fatal';
  return 'retry';
}

export interface MemberRow { user_id: string; full_name: string; kind: string; is_active: boolean }
export interface AssignmentRow { staff_user_id: string; team_number: number }

/** Кого можна обрати: активний супровід і каченята, призначені на зміну; одна людина — один рядок. */
export function shiftPeople(assignments: AssignmentRow[], members: MemberRow[], withTelegram: Set<string>): Person[] {
  const byId = new Map(members.map((m) => [m.user_id, m]));
  const out = new Map<string, Person>();
  for (const a of assignments) {
    const m = byId.get(a.staff_user_id);
    if (!m || !m.is_active || (m.kind !== 'supervisor' && m.kind !== 'duckling')) continue;
    let p = out.get(m.user_id);
    if (!p) {
      p = { user_id: m.user_id, full_name: m.full_name, kind: m.kind, teams: [], has_telegram: withTelegram.has(m.user_id) };
      out.set(m.user_id, p);
    }
    if (Number.isFinite(a.team_number) && !p.teams.includes(a.team_number)) p.teams.push(a.team_number);
  }
  return [...out.values()]
    .map((p) => ({ ...p, teams: [...p.teams].sort((x, y) => x - y) }))
    .sort((a, b) => a.full_name.localeCompare(b.full_name, 'uk'));
}

export interface ResponsibilityRow {
  id: string;
  shift_id: string;
  staff_user_id: string;
  text: string;
  created_at: string;
  updated_at: string;
}

/** Рядок відповідальності для адмінки. */
export function toItem(row: ResponsibilityRow, member: MemberRow | undefined, hasTelegram: boolean): Item {
  const kind = (['supervisor', 'duckling', 'doctor'] as const).find((k) => k === member?.kind) ?? 'supervisor';
  return {
    id: row.id,
    shift_id: row.shift_id,
    staff_user_id: row.staff_user_id,
    text: row.text,
    full_name: member?.full_name ?? 'Невідомий працівник',
    kind,
    has_telegram: hasTelegram,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

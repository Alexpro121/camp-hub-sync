import { admin, corsHeaders, json, requireUser } from '../_shared/accounts.ts';
import { BOT_TOKEN, userIsAdmin } from '../_shared/telegramServer.ts';
import {
  assignedMessage,
  assignmentKey,
  editedMessage,
  groupReminders,
  isUuid,
  type Item,
  kyivParts,
  type MemberRow,
  normalizeText,
  reminderMessage,
  reminderSlot,
  removedMessage,
  type ResponsibilityRow,
  shiftPeople,
  toItem,
  transferredMessage,
} from '../_shared/responsibilities.ts';
import { sendHtml, sendPinned, unpin } from './telegram.ts';

/**
 * Відповідальності супроводу на зміні («Назначити» в адмінці).
 * Усі записи й усі повідомлення бота йдуть лише через цю функцію (service role).
 *
 * Дії адміна (сесія Supabase + роль admin): list, create, update, reassign, remove.
 * Людина отримує повідомлення в боті, і воно закріплюється; в рядку зберігаються chat id і message id
 * поточного закріпленого повідомлення, щоб при зміні чи знятті його відкріпити.
 * Збій Telegram ніколи не скасовує зміну в базі: відповідь лише каже notified:false.
 *
 * remind — службовий виклик pg_cron щогодини з токеном (у ops_tokens лише sha256, purpose
 * 'responsibility-reminders'). Надсилає лише о 9:00, 14:00 і 19:00 за Києвом, кожен слот один раз.
 */

type Svc = ReturnType<typeof admin>;
type StoredRow = ResponsibilityRow & { tg_chat_id: number | null; tg_message_id: number | null };

const ROW = 'id, shift_id, staff_user_id, text, created_at, updated_at, tg_chat_id, tg_message_id';
const PURPOSE = 'responsibility-reminders';

class HttpError extends Error {
  constructor(public status: number, public code: string) {
    super(code);
  }
}
const fail = (status: number, code: string): never => {
  throw new HttpError(status, code);
};

const sha256 = async (s: string) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))).map((b) => b.toString(16).padStart(2, '0')).join('');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Зміна, яка існує й не видалена. */
async function liveShift(svc: Svc, id: string): Promise<{ id: string; name: string } | null> {
  const { data, error } = await svc.from('shifts').select('id, name').eq('id', id).is('deleted_at', null).maybeSingle();
  if (error) fail(500, 'db_error');
  return (data as { id: string; name: string } | null) ?? null;
}

async function shiftName(svc: Svc, id: string): Promise<string> {
  const { data } = await svc.from('shifts').select('name').eq('id', id).maybeSingle();
  return (data as { name?: string } | null)?.name ?? '';
}

async function membersById(svc: Svc, ids: string[]): Promise<Map<string, MemberRow>> {
  const uniq = [...new Set(ids)];
  if (!uniq.length) return new Map();
  const { data, error } = await svc.from('staff_members').select('user_id, full_name, kind, is_active').in('user_id', uniq);
  if (error) fail(500, 'db_error');
  return new Map(((data ?? []) as MemberRow[]).map((m) => [m.user_id, m]));
}

/** Telegram чати людей з активною прив'язкою працівника (лише для активних акаунтів із members). */
async function chatsFor(svc: Svc, members: Map<string, MemberRow>): Promise<Map<string, number>> {
  const ids = [...members.values()].filter((m) => m.is_active).map((m) => m.user_id);
  if (!ids.length) return new Map();
  const { data } = await svc.from('telegram_links').select('tg_user_id, user_id').eq('kind', 'staff').eq('status', 'active').in('user_id', ids);
  const out = new Map<string, number>();
  for (const l of (data ?? []) as { tg_user_id: number; user_id: string }[]) {
    const chat = Number(l.tg_user_id);
    if (l.user_id && Number.isSafeInteger(chat) && chat > 0) out.set(l.user_id, chat);
  }
  return out;
}

async function chatOf(svc: Svc, userId: string): Promise<number | null> {
  return (await chatsFor(svc, await membersById(svc, [userId]))).get(userId) ?? null;
}

async function itemOf(svc: Svc, row: ResponsibilityRow): Promise<Item> {
  const members = await membersById(svc, [row.staff_user_id]);
  const chats = await chatsFor(svc, members);
  return toItem(row, members.get(row.staff_user_id), chats.has(row.staff_user_id));
}

/**
 * Рядок для відповіді після того, як зміна в базі вже збережена: збій читання тут
 * не повинен перетворюватися на 500 (адмін повторив би дію і створив дубль).
 */
async function itemAfterWrite(svc: Svc, row: ResponsibilityRow, member: MemberRow | undefined, hasTelegram: boolean): Promise<Item> {
  try {
    return await itemOf(svc, row);
  } catch (e) {
    warn('item reload failed', e);
    return toItem(row, member?.user_id === row.staff_user_id ? member : undefined, hasTelegram);
  }
}

const warn = (what: string, e: unknown) =>
  console.warn(`[responsibilities] ${what}:`, e instanceof HttpError ? e.code : e instanceof Error ? e.message : 'unknown');

/** Активний супровід/каченя, призначений на цю зміну, або null. */
async function onShift(svc: Svc, shiftId: string, userId: string): Promise<MemberRow | null> {
  const { data, error } = await svc.from('staff_assignments').select('team_number').eq('shift_id', shiftId).eq('staff_user_id', userId).limit(1);
  if (error) fail(500, 'db_error');
  if (!data?.length) return null;
  const m = (await membersById(svc, [userId])).get(userId);
  return m?.is_active && (m.kind === 'supervisor' || m.kind === 'duckling') ? m : null;
}

async function loadRow(svc: Svc, id: unknown): Promise<StoredRow> {
  if (!isUuid(id)) fail(400, 'bad_request');
  const { data, error } = await svc.from('staff_responsibilities').select(ROW).eq('id', id as string).maybeSingle();
  if (error) fail(500, 'db_error');
  if (!data) fail(404, 'not_found');
  return data as StoredRow;
}

/**
 * Рядок змінили або видалили паралельно (інший адмін чи повторений запит):
 * 404, якщо його вже немає, інакше 409 conflict. Завжди кидає.
 */
async function raceFail(svc: Svc, id: string): Promise<never> {
  const { data, error } = await svc.from('staff_responsibilities').select('id').eq('id', id).maybeSingle();
  if (!error && !data) fail(404, 'not_found');
  return fail(409, 'conflict');
}

/**
 * Оптимістичне блокування: оновлюємо лише ту версію рядка (updated_at), яку прочитали.
 * Тригер змінює updated_at при кожному UPDATE, тож паралельна зміна дасть 0 рядків → 404/409, і нічого не надсилаємо.
 */
async function saveRow(svc: Svc, row: StoredRow, patch: Record<string, unknown>): Promise<StoredRow> {
  const { data, error } = await svc.from('staff_responsibilities').update(patch)
    .eq('id', row.id).eq('updated_at', row.updated_at).select(ROW).maybeSingle();
  if (error) fail(500, 'db_error');
  if (!data) await raceFail(svc, row.id);
  return data as StoredRow;
}

type Ids = { tg_chat_id: number | null; tg_message_id: number | null };
const storedIds = (row: StoredRow): Ids => ({ tg_chat_id: row.tg_chat_id, tg_message_id: row.tg_message_id });

/** Записати id повідомлення лише в ту версію рядка, яку ця дія щойно зберегла. */
async function writeIds(svc: Svc, row: StoredRow, ids: Ids): Promise<{ row: StoredRow | null; dbError: boolean }> {
  try {
    const { data, error } = await svc.from('staff_responsibilities').update(ids)
      .eq('id', row.id).eq('updated_at', row.updated_at).select(ROW).maybeSingle();
    if (error) return { row: null, dbError: true };
    return { row: (data as StoredRow | null) ?? null, dbError: false };
  } catch (e) {
    warn('id write failed', e);
    return { row: null, dbError: true };
  }
}

/**
 * Відкріпити попереднє повідомлення рядка, якщо воно було.
 * true — закріпленого повідомлення більше немає (або й не було); false — відкріпити не вдалося.
 */
async function unpinStored(row: StoredRow): Promise<boolean> {
  if (!row.tg_chat_id || !row.tg_message_id) return true;
  return await unpin(Number(row.tg_chat_id), Number(row.tg_message_id));
}

/**
 * Надіслати й закріпити повідомлення людині рядка; записати id.
 * row — версія, яку ця дія щойно зберегла (id повідомлення в ній уже null).
 * keepIds — старе повідомлення, яке не вдалося відкріпити: якщо нове не надіслано, лишаємо його id в рядку,
 * щоб наступна зміна чи зняття спробували відкріпити ще раз.
 * Збої Telegram і читань тут не кидають: зміна вже збережена, відповідь лише каже notified:false.
 * Кидає лише 404/409, якщо рядок паралельно видалили чи змінили (тоді щойно закріплене повідомлення відкріплюємо).
 */
async function notifyPinned(svc: Svc, row: StoredRow, html: string, keepIds?: Ids): Promise<{ row: StoredRow; notified: boolean }> {
  let chat: number | null = null;
  try {
    chat = await chatOf(svc, row.staff_user_id);
  } catch (e) {
    warn('chat lookup failed', e);
  }
  const messageId = chat ? await sendPinned(chat, html) : null;
  if (messageId === null || chat === null) {
    if (keepIds?.tg_chat_id && keepIds.tg_message_id) {
      const kept = await writeIds(svc, row, keepIds);
      if (kept.row) row = kept.row;
    }
    return { row, notified: false };
  }
  const written = await writeIds(svc, row, { tg_chat_id: chat, tg_message_id: messageId });
  if (written.row) return { row: written.row, notified: true };
  // Id не збереглися: не лишаємо закріплене повідомлення, на яке не вказує жоден рядок.
  await unpin(chat, messageId);
  if (written.dbError) return { row, notified: true };
  return await raceFail(svc, row.id);
}

// ---------- Дії адміна ----------

async function list(svc: Svc, body: Record<string, unknown>) {
  if (!isUuid(body.shift_id)) fail(400, 'bad_request');
  const shift = await liveShift(svc, body.shift_id as string);
  if (!shift) fail(404, 'not_found');
  const [{ data: rows, error: rErr }, { data: assigns, error: aErr }] = await Promise.all([
    svc.from('staff_responsibilities').select(ROW).eq('shift_id', shift!.id).order('created_at', { ascending: true }),
    svc.from('staff_assignments').select('staff_user_id, team_number').eq('shift_id', shift!.id),
  ]);
  if (rErr || aErr) fail(500, 'db_error');
  const resp = (rows ?? []) as StoredRow[];
  const assignments = (assigns ?? []) as { staff_user_id: string; team_number: number }[];
  const members = await membersById(svc, [...resp.map((r) => r.staff_user_id), ...assignments.map((a) => a.staff_user_id)]);
  const chats = await chatsFor(svc, members);
  const tgSet = new Set(chats.keys());
  return json({
    shift: { id: shift!.id, name: shift!.name },
    items: resp.map((r) => toItem(r, members.get(r.staff_user_id), tgSet.has(r.staff_user_id))),
    staff: shiftPeople(assignments, [...members.values()], tgSet),
  });
}

async function create(svc: Svc, body: Record<string, unknown>, actorId: string) {
  if (!isUuid(body.shift_id) || !isUuid(body.staff_user_id)) fail(400, 'bad_request');
  const text = normalizeText(body.text);
  if (!text) fail(400, 'text_invalid');
  const shift = await liveShift(svc, body.shift_id as string);
  if (!shift) fail(404, 'not_found');
  const userId = body.staff_user_id as string;
  const member = await onShift(svc, shift!.id, userId);
  if (!member) fail(409, 'not_on_shift');

  const { data, error } = await svc.from('staff_responsibilities')
    .insert({ shift_id: shift!.id, staff_user_id: userId, text, created_by: actorId })
    .select(ROW).single();
  if (error || !data) fail(500, 'db_error');
  // Далі запис уже в базі: будь-який збій лише робить notified:false, але не 500.
  const sent = await notifyPinned(svc, data as StoredRow, assignedMessage(shift!.name, text!));
  return json({ item: await itemAfterWrite(svc, sent.row, member!, sent.notified), notified: sent.notified });
}

async function update(svc: Svc, body: Record<string, unknown>) {
  const row = await loadRow(svc, body.id);
  const text = normalizeText(body.text);
  if (!text) fail(400, 'text_invalid');
  if (text === row.text) return json({ item: await itemOf(svc, row), notified: false });

  // Id старого повідомлення очищаємо разом із текстом: якщо далі щось зламається,
  // рядок не вказуватиме на вже відкріплене повідомлення.
  const saved = await saveRow(svc, row, { text, tg_chat_id: null, tg_message_id: null });
  const unpinned = await unpinStored(row);
  const sent = await notifyPinned(svc, saved, editedMessage(await shiftName(svc, row.shift_id), text!), unpinned ? undefined : storedIds(row));
  return json({ item: await itemAfterWrite(svc, sent.row, undefined, sent.notified), notified: sent.notified });
}

async function reassign(svc: Svc, body: Record<string, unknown>) {
  const row = await loadRow(svc, body.id);
  if (!isUuid(body.staff_user_id)) fail(400, 'bad_request');
  const userId = body.staff_user_id as string;
  if (userId === row.staff_user_id) fail(400, 'same_person');
  const member = await onShift(svc, row.shift_id, userId);
  if (!member) fail(409, 'not_on_shift');

  const saved = await saveRow(svc, row, { staff_user_id: userId, tg_chat_id: null, tg_message_id: null });
  const name = await shiftName(svc, row.shift_id);
  // Попередня людина: відкріпити її повідомлення й сказати, що відповідальність передано.
  const unpinned = await unpinStored(row);
  try {
    const oldChat = await chatOf(svc, row.staff_user_id);
    if (oldChat) await sendHtml(oldChat, transferredMessage(name, row.text));
  } catch (e) {
    warn('old person notify failed', e);
  }
  const sent = await notifyPinned(svc, saved, assignedMessage(name, saved.text), unpinned ? undefined : storedIds(row));
  return json({ item: await itemAfterWrite(svc, sent.row, member!, sent.notified), notified: sent.notified });
}

async function remove(svc: Svc, body: Record<string, unknown>) {
  const row = await loadRow(svc, body.id);
  // Видаляємо лише прочитану версію: якщо рядок паралельно змінили, його поточне повідомлення нам невідоме.
  const { data, error } = await svc.from('staff_responsibilities').delete()
    .eq('id', row.id).eq('updated_at', row.updated_at).select('id');
  if (error) fail(500, 'db_error');
  if (!data?.length) await raceFail(svc, row.id);
  let notified = false;
  try {
    await unpinStored(row);
    const chat = await chatOf(svc, row.staff_user_id);
    notified = chat ? (await sendHtml(chat, removedMessage(await shiftName(svc, row.shift_id), row.text))) !== null : false;
  } catch (e) {
    warn('remove notify failed', e);
  }
  return json({ ok: true, notified });
}

// ---------- Нагадування (pg_cron) ----------

async function remind(svc: Svc, body: Record<string, unknown>) {
  const token = String(body.token ?? '');
  if (token.length < 32) fail(401, 'unauthorized');
  const { data: tok } = await svc.from('ops_tokens').select('token_hash').eq('token_hash', await sha256(token))
    .eq('purpose', PURPOSE).gt('expires_at', new Date().toISOString()).maybeSingle();
  if (!tok) fail(401, 'unauthorized');
  if (!BOT_TOKEN) fail(503, 'telegram_not_configured');

  const now = new Date();
  const slot = reminderSlot(now);
  if (!slot) return json({ sent: 0, skipped: 'not_reminder_hour' });
  // Слот «бронюється» до розсилки: повторний виклик тієї ж години нічого не надішле.
  const { error: claimErr } = await svc.from('responsibility_reminder_runs').insert({ slot });
  if (claimErr) {
    if (claimErr.code === '23505') return json({ sent: 0, skipped: 'already_sent' });
    fail(500, 'db_error');
  }

  const today = kyivParts(now).date;
  const { data: shifts, error: sErr } = await svc.from('shifts').select('id, name')
    .is('deleted_at', null).lte('start_date', today).gte('end_date', today);
  if (sErr) fail(500, 'db_error');
  const names = new Map(((shifts ?? []) as { id: string; name: string }[]).map((s) => [s.id, s.name]));
  let sent = 0;
  if (names.size) {
    const { data: rows, error: rErr } = await svc.from('staff_responsibilities')
      .select('staff_user_id, shift_id, text, created_at').in('shift_id', [...names.keys()]);
    if (rErr) fail(500, 'db_error');
    const found = (rows ?? []) as { staff_user_id: string; shift_id: string; text: string; created_at: string }[];
    // Людину могли прибрати зі зміни (Зміни → Редагувати → Супровід), а відповідальність лишилася: їй не нагадуємо.
    const { data: assigns, error: aErr } = await svc.from('staff_assignments')
      .select('shift_id, staff_user_id').in('shift_id', [...names.keys()]);
    if (aErr) fail(500, 'db_error');
    const assigned = new Set(((assigns ?? []) as { shift_id: string; staff_user_id: string }[])
      .map((a) => assignmentKey(a.shift_id, a.staff_user_id)));
    const chats = await chatsFor(svc, await membersById(svc, found.map((r) => r.staff_user_id)));
    for (const msg of groupReminders(found, chats, names, assigned)) {
      if ((await sendHtml(msg.chatId, reminderMessage(msg.shiftName, msg.texts))) !== null) sent++;
      // Bot API: не більше ~30 повідомлень на секунду.
      await sleep(60);
    }
  }
  await svc.from('responsibility_reminder_runs').update({ sent }).eq('slot', slot);
  return json({ sent });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  try {
    const raw = await req.json().catch(() => null);
    const body = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
    const action = String(body.action ?? '');
    const svc = admin();

    if (action === 'remind') return await remind(svc, body);

    const auth = await requireUser(req);
    // Код помилки в одному форматі з рештою дій ({ error: code }).
    if (auth.response) return json({ error: 'unauthorized' }, 401);
    const actorId = auth.user!.id;
    if (!(await userIsAdmin(svc, actorId))) return json({ error: 'forbidden' }, 403);

    switch (action) {
      case 'list': return await list(svc, body);
      case 'create': return await create(svc, body, actorId);
      case 'update': return await update(svc, body);
      case 'reassign': return await reassign(svc, body);
      case 'remove': return await remove(svc, body);
      default: return json({ error: 'bad_request' }, 400);
    }
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.code }, e.status);
    console.error('[responsibilities] failed:', e instanceof Error ? e.message : 'unknown');
    return json({ error: 'server_error' }, 500);
  }
});

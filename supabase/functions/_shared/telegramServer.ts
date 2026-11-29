import { createClient } from 'npm:@supabase/supabase-js@2.57.4';
import { admin, ANON_KEY, ensureRole, SUPABASE_URL } from './accounts.ts';
import { parseAdminIds } from './telegramCore.ts';

/** Налаштування бота (секрети функцій Supabase). */
export const BOT_TOKEN = Deno.env.get('TELEGRAM_BOT_TOKEN') ?? '';
export const WEBHOOK_SECRET = Deno.env.get('TELEGRAM_WEBHOOK_SECRET') ?? '';
export const WEBAPP_URL = (Deno.env.get('TELEGRAM_WEBAPP_URL') ?? '').replace(/\/+$/, '');
/** Telegram ID адміністраторів. Пароль адміна в боті не використовується. */
export const ADMIN_TG_IDS = parseAdminIds(Deno.env.get('TELEGRAM_ADMIN_IDS'));
/** Скільки секунд дійсний initData з Mini App (за замовчуванням доба). */
export const INIT_DATA_MAX_AGE = Number(Deno.env.get('TELEGRAM_INITDATA_MAX_AGE') ?? '') || 86_400;

type Svc = ReturnType<typeof admin>;

/**
 * Код у посиланні реєстрації супроводу (t.me/<бот>?start=reg_<код>).
 * Береться з TELEGRAM_REGISTER_CODE, а якщо його немає — стабільно виводиться з секрету вебхука,
 * тож вгадати посилання неможливо. Щоб «відкликати» старе посилання, задайте новий TELEGRAM_REGISTER_CODE.
 */
export async function registrationPayload(): Promise<string | null> {
  const custom = (Deno.env.get('TELEGRAM_REGISTER_CODE') ?? '').trim();
  if (/^[A-Za-z0-9_-]{8,40}$/.test(custom)) return `reg_${custom}`;
  if (!WEBHOOK_SECRET) return null;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode('staff-registration-link')));
  return `reg_${Array.from(sig.slice(0, 10)).map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

let botUsername: string | null = null;

/** Повне посилання для реєстрації працівників або null, якщо бот не налаштований. */
export async function registrationLink(): Promise<string | null> {
  const payload = await registrationPayload();
  if (!payload) return null;
  if (!botUsername) botUsername = (await tg<{ username?: string }>('getMe', {}))?.username ?? null;
  return botUsername ? `https://t.me/${botUsername}?start=${payload}` : null;
}

/** Результат виклику Bot API з кодом помилки (щоб відрізнити «вже відкріплено» від збою мережі). */
export type TgResult<T> =
  | { ok: true; result: T }
  | { ok: false; code: number | null; description: string; retryAfter: number | null };

/** Виклик Bot API з деталями помилки. Ніколи не кидає. Вміст повідомлень у журнал не пишемо, лише код помилки. */
export async function tgCall<T = unknown>(method: string, payload: Record<string, unknown>): Promise<TgResult<T>> {
  if (!BOT_TOKEN) return { ok: false, code: null, description: 'not_configured', retryAfter: null };
  try {
    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const body = await res.json().catch(() => null);
    if (!body?.ok) {
      const code = typeof body?.error_code === 'number' ? body.error_code : res.status;
      console.warn(`[telegram] ${method} failed: ${code}`);
      const retry = Number(body?.parameters?.retry_after);
      return {
        ok: false,
        code,
        description: typeof body?.description === 'string' ? body.description : '',
        retryAfter: Number.isFinite(retry) && retry > 0 ? retry : null,
      };
    }
    return { ok: true, result: body.result as T };
  } catch {
    console.warn(`[telegram] ${method} network error`);
    return { ok: false, code: null, description: 'network_error', retryAfter: null };
  }
}

/** Виклик Bot API. Повертає result або null; ніколи не кидає. */
export async function tg<T = unknown>(method: string, payload: Record<string, unknown>): Promise<T | null> {
  const r = await tgCall<T>(method, payload);
  return r.ok ? r.result : null;
}

/** Кнопка відкриття Mini App під повідомленням. */
export const openAppKeyboard = (text = 'Відкрити застосунок') => ({
  inline_keyboard: [[{ text, web_app: { url: WEBAPP_URL } }]],
});

/** Чи має акаунт роль адміністратора в базі. */
export async function userIsAdmin(svc: Svc, userId: string): Promise<boolean> {
  const { data } = await svc.from('user_roles').select('id').eq('user_id', userId).eq('role', 'admin').limit(1);
  return Boolean(data?.length);
}

/**
 * Роль адміна зі списку TELEGRAM_ADMIN_IDS: видається, поки ID у списку, і забирається, коли його прибрали.
 * Роль, видану інакше (не зі списку), не чіпаємо. Повертає, чи акаунт зараз адмін.
 */
export async function syncEnvAdmin(svc: Svc, tgId: number, userId: string, kind: string, adminFromEnv: boolean): Promise<boolean> {
  if (ADMIN_TG_IDS.has(tgId) && kind !== 'doctor') {
    if (!(await userIsAdmin(svc, userId))) {
      await ensureRole(svc, userId, 'admin', { team_number: null });
      await svc.from('telegram_links').update({ admin_from_env: true }).eq('tg_user_id', tgId);
    }
    return true;
  }
  if (adminFromEnv) {
    await svc.from('user_roles').delete().eq('user_id', userId).eq('role', 'admin');
    await svc.from('telegram_links').update({ admin_from_env: false }).eq('tg_user_id', tgId);
    return false;
  }
  return userIsAdmin(svc, userId);
}

/** Відкликає всі сесії акаунтів (refresh-токени), щоб старий пристрій не зберіг доступ. */
export async function revokeSessions(svc: Svc, userIds: string[]): Promise<void> {
  for (const id of new Set(userIds)) {
    const { error } = await svc.rpc('telegram_revoke_sessions', { p_user: id });
    if (error) console.warn('[telegram] session revoke failed');
  }
}

/** Внутрішні акаунти входу дитини (child-login / tg-auth). */
export async function childAuthUserIds(svc: Svc, childId: string): Promise<string[]> {
  const { data } = await svc.from('user_roles').select('user_id').eq('role', 'child').eq('child_id', childId);
  return (data ?? []).map((r: { user_id: string }) => r.user_id);
}

/**
 * Сесія для акаунта супроводу без пароля: одноразове посилання, яке сервер одразу ж і підтверджує.
 * Працює незалежно від того, чи людина колись задавала пароль.
 */
export async function sessionForUser(svc: Svc, userId: string) {
  const { data: u, error: userErr } = await svc.auth.admin.getUserById(userId);
  const email = u?.user?.email;
  if (userErr || !email) throw new Error('account_unavailable');
  const { data: link, error } = await svc.auth.admin.generateLink({ type: 'magiclink', email });
  const hashed = link?.properties?.hashed_token;
  if (error || !hashed) throw new Error('session_failed');
  const pub = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false } });
  const { data, error: otpErr } = await pub.auth.verifyOtp({ token_hash: hashed, type: 'magiclink' });
  if (otpErr || !data?.session) throw new Error('session_failed');
  return data.session;
}

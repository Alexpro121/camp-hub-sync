import { supabase } from '@/integrations/supabase/client';
import type { StaffKind } from '@/lib/staffApi';

/** Відповідальність людини на зміні (як її повертає функція `responsibilities`). */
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

/** Людина із супроводу, призначена на зміну (лікарі не входять). */
export interface Person {
  user_id: string;
  full_name: string;
  kind: 'supervisor' | 'duckling';
  teams: number[];
  has_telegram: boolean;
}

export interface ListResult { shift: { id: string; name: string }; items: Item[]; staff: Person[] }
export interface MutateResult { item: Item; notified: boolean }

export const RESP_TEXT_MAX = 1000;

/** Як на сервері (normalizeText у _shared/responsibilities.ts): NFC, переноси лише \n, без керівних символів, обрізаний. */
export const normalizeRespText = (s: string) =>
  s
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim();

/** Довжина в кодових точках, як рахує сервер (char_length у Postgres): емодзі — один символ. */
export const respTextLength = (s: string) => [...s].length;

/** Викликає функцію відповідальностей; код помилки сервера — у message (як у staffCall). */
export async function respCall<T = unknown>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions
    .invoke<T & { error?: string }>('responsibilities', { body })
    .catch((e) => ({ data: null, error: e }));
  if (error || data?.error) {
    let code = data?.error;
    if (!code && error?.context instanceof Response) {
      try { code = (await error.context.clone().json())?.error; } catch { /* response has no JSON */ }
    }
    throw new Error(code || 'failed');
  }
  return data as T;
}

export const RESP_ERR: Record<string, string> = {
  forbidden: 'Потрібні права адміністратора',
  unauthorized: 'Увійдіть знову',
  not_found: 'Зміну або відповідальність не знайдено — її, мабуть, уже змінили. Список оновлено',
  text_invalid: `Опишіть відповідальність (від 1 до ${RESP_TEXT_MAX} символів)`,
  not_on_shift: 'Ця людина вже не призначена на цю зміну. Список людей оновлено',
  same_person: 'Оберіть іншу людину',
  conflict: 'Цю відповідальність щойно змінив хтось інший. Список оновлено — перевірте й спробуйте ще раз',
  bad_request: 'Некоректний запит',
};
export const respErr = (e: unknown) => RESP_ERR[(e as Error)?.message] ?? 'Щось пішло не так. Спробуйте ще раз';

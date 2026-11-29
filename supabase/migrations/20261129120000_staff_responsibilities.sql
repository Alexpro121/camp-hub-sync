-- Відповідальності супроводу на зміні («Назначити» в адмінці): адмін пише вільним текстом,
-- за що відповідає людина зі супроводу цієї зміни. Записи й повідомлення бота йдуть лише через
-- функцію responsibilities (service role); у рядку зберігається chat id і message id поточного
-- закріпленого повідомлення, щоб при зміні чи знятті його відкріпити.
-- Нагадування: pg_cron щогодини викликає функцію (через pg_net), а вона надсилає лише о 9, 14 і 19
-- за Києвом і кожен слот один раз (responsibility_reminder_runs). Токен виклику не зберігається
-- в репозиторії: задачу створює private.schedule_responsibility_reminders(url) під час розгортання.

CREATE TABLE IF NOT EXISTS public.staff_responsibilities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shift_id uuid NOT NULL REFERENCES public.shifts(id) ON DELETE CASCADE,
  staff_user_id uuid NOT NULL REFERENCES public.staff_members(user_id) ON DELETE CASCADE,
  text text NOT NULL CHECK (char_length(btrim(text)) BETWEEN 1 AND 1000),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  tg_chat_id bigint,
  tg_message_id bigint
);
CREATE INDEX IF NOT EXISTS staff_responsibilities_shift_idx ON public.staff_responsibilities (shift_id, created_at);
CREATE INDEX IF NOT EXISTS staff_responsibilities_staff_idx ON public.staff_responsibilities (staff_user_id);

DROP TRIGGER IF EXISTS update_staff_responsibilities_updated_at ON public.staff_responsibilities;
CREATE TRIGGER update_staff_responsibilities_updated_at BEFORE UPDATE ON public.staff_responsibilities
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Читати можуть адмін і сам працівник (свої рядки); писати — лише service role (функція).
ALTER TABLE public.staff_responsibilities ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.staff_responsibilities FROM anon, authenticated;
GRANT SELECT ON public.staff_responsibilities TO authenticated;
GRANT ALL ON public.staff_responsibilities TO service_role;
DROP POLICY IF EXISTS "responsibilities read admin or own" ON public.staff_responsibilities;
CREATE POLICY "responsibilities read admin or own" ON public.staff_responsibilities FOR SELECT TO authenticated
  USING (private.has_role(auth.uid(), 'admin') OR staff_user_id = auth.uid());

-- Які слоти нагадувань уже розіслано (ключ «YYYY-MM-DD-HH» за Києвом). Лише для service role.
CREATE TABLE IF NOT EXISTS public.responsibility_reminder_runs (
  slot text PRIMARY KEY,
  sent integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.responsibility_reminder_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.responsibility_reminder_runs FROM anon, authenticated;
GRANT ALL ON public.responsibility_reminder_runs TO service_role;

CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- Вмикає (або переналаштовує) щогодинні нагадування: новий випадковий токен, у ops_tokens лише
-- його sha256 (hex, як перевіряє функція), старі токени цього призначення видаляються.
-- Виклик після розгортання функції:
--   select private.schedule_responsibility_reminders('https://<project>.supabase.co/functions/v1/responsibilities');
-- Вимкнути: select cron.unschedule('responsibility-reminders');
CREATE OR REPLACE FUNCTION private.schedule_responsibility_reminders(p_url text)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_token text;
  v_job bigint;
BEGIN
  IF p_url IS NULL OR p_url !~ '^https://[^[:space:]'']+$' THEN
    RAISE EXCEPTION 'p_url must be an https:// URL';
  END IF;

  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  DELETE FROM public.ops_tokens WHERE purpose = 'responsibility-reminders';
  INSERT INTO public.ops_tokens (token_hash, purpose, expires_at)
  VALUES (encode(extensions.digest(v_token, 'sha256'), 'hex'), 'responsibility-reminders', now() + interval '100 years');

  PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'responsibility-reminders';
  v_job := cron.schedule(
    'responsibility-reminders',
    '0 * * * *',
    format(
      $cmd$SELECT net.http_post(url := %L, body := jsonb_build_object('action', 'remind', 'token', %L), headers := '{"Content-Type": "application/json"}'::jsonb, timeout_milliseconds := 60000)$cmd$,
      p_url, v_token
    )
  );
  RETURN v_job;
END;
$$;
REVOKE ALL ON FUNCTION private.schedule_responsibility_reminders(text) FROM PUBLIC, anon, authenticated;

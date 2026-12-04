-- Супровід може вести дві команди одночасно (наприклад, команду короткої зміни й команду довгої).
-- Раніше всі перевірки «це моя команда» порівнювали з private.my_team(), яка повертає ОДНУ команду
-- (першу з активних змін), тож для другої команди сервер відмовляв: переведення й заміни дітей
-- (forbidden_foreign_team_transfer), залізні долари, правки дітей, таланти, купе, ярмарок, бронювання
-- залу, розклад і медіа талантів.
-- Тепер перевірка йде через private.is_my_team(user, team, shift): команда належить людині, якщо вона
-- призначена на неї в будь-якій зміні, що триває сьогодні (за Києвом). Якщо відомо зміну (у дітей,
-- запитів на обмін купе), вона теж має збігатися, тож однаковий номер команди в іншій зміні не дає доступу.
-- Поза датами змін поведінка як раніше (private.my_team). private.my_team лишається без змін.

-- 1. Перевірка «команда моя»
CREATE OR REPLACE FUNCTION private.is_my_team(_user_id uuid, _team integer, _shift_id uuid DEFAULT NULL)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT _user_id IS NOT NULL AND _team IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.staff_members WHERE user_id = _user_id AND (kind = 'doctor' OR NOT is_active))
    AND CASE
      WHEN EXISTS (
        SELECT 1 FROM public.staff_assignments a JOIN public.shifts s ON s.id = a.shift_id
         WHERE a.staff_user_id = _user_id AND s.deleted_at IS NULL
           AND (now() AT TIME ZONE 'Europe/Kyiv')::date BETWEEN s.start_date AND s.end_date)
      THEN EXISTS (
        SELECT 1 FROM public.staff_assignments a JOIN public.shifts s ON s.id = a.shift_id
         WHERE a.staff_user_id = _user_id AND s.deleted_at IS NULL
           AND (now() AT TIME ZONE 'Europe/Kyiv')::date BETWEEN s.start_date AND s.end_date
           AND a.team_number = _team
           AND (_shift_id IS NULL OR a.shift_id = _shift_id))
      ELSE COALESCE(private.my_team(_user_id) = _team, false)
    END;
$$;

-- Розклад: пункт належить супроводу, якщо він адресований рівно одній команді і вона «моя».
CREATE OR REPLACE FUNCTION private.is_my_team_target(_user_id uuid, _targets jsonb)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT CASE
    WHEN jsonb_typeof(_targets) = 'array' AND jsonb_array_length(_targets) = 1
         AND jsonb_typeof(_targets -> 0) = 'number' AND (_targets ->> 0) ~ '^[0-9]{1,9}$'
    THEN private.is_my_team(_user_id, (_targets ->> 0)::integer)
    ELSE false
  END;
$$;

-- Медіа талантів: тека «team-N».
CREATE OR REPLACE FUNCTION private.is_my_team_folder(_user_id uuid, _folder text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT CASE
    WHEN _folder ~ '^team-[0-9]{1,9}$' THEN private.is_my_team(_user_id, substr(_folder, 6)::integer)
    ELSE false
  END;
$$;

REVOKE ALL ON FUNCTION private.is_my_team(uuid, integer, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.is_my_team_target(uuid, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.is_my_team_folder(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.is_my_team(uuid, integer, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.is_my_team_target(uuid, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.is_my_team_folder(uuid, text) TO authenticated, service_role;

-- 2. Політики (ті самі назви, дії й ролі; змінено лише перевірку команди)
DROP POLICY IF EXISTS "Staff can insert own team children" ON public.children;
CREATE POLICY "Staff can insert own team children" ON public.children FOR INSERT TO authenticated
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (private.is_staff(auth.uid()) AND private.is_my_team(auth.uid(), team_number, shift_id)));

DROP POLICY IF EXISTS "Supervisors update own team children" ON public.children;
CREATE POLICY "Supervisors update own team children" ON public.children FOR UPDATE TO authenticated
  USING (deleted_at IS NULL AND (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (private.is_staff(auth.uid()) AND private.is_my_team(auth.uid(), team_number, shift_id))))
  WITH CHECK (deleted_at IS NULL AND (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (private.is_staff(auth.uid()) AND private.is_my_team(auth.uid(), team_number, shift_id))));

DROP POLICY IF EXISTS "staff manage team swap requests" ON public.coupe_swap_requests;
CREATE POLICY "staff manage team swap requests" ON public.coupe_swap_requests FOR ALL TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (private.is_staff(auth.uid()) AND private.is_my_team(auth.uid(), team_number, shift_id)))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (private.is_staff(auth.uid()) AND private.is_my_team(auth.uid(), team_number, shift_id)));

DROP POLICY IF EXISTS "staff see team swap requests" ON public.coupe_swap_requests;
CREATE POLICY "staff see team swap requests" ON public.coupe_swap_requests FOR SELECT TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (private.is_staff(auth.uid()) AND private.is_my_team(auth.uid(), team_number, shift_id)));

DROP POLICY IF EXISTS "Supervisors read own team fair payments" ON public.fair_payments;
CREATE POLICY "Supervisors read own team fair payments" ON public.fair_payments FOR SELECT TO authenticated
  USING (private.is_my_team(auth.uid(), team_number));

DROP POLICY IF EXISTS "Staff manage own fair settings" ON public.fair_settings;
CREATE POLICY "Staff manage own fair settings" ON public.fair_settings FOR ALL TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (supervisor_user_id = auth.uid() AND private.my_team(auth.uid()) IS NOT NULL
        AND (team_number IS NULL OR private.is_my_team(auth.uid(), team_number))))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (supervisor_user_id = auth.uid() AND private.my_team(auth.uid()) IS NOT NULL
        AND (team_number IS NULL OR private.is_my_team(auth.uid(), team_number))));

DROP POLICY IF EXISTS "Staff can book for own team" ON public.hall_bookings;
CREATE POLICY "Staff can book for own team" ON public.hall_bookings FOR INSERT TO authenticated
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (private.is_staff(auth.uid()) AND private.is_my_team(auth.uid(), team_number, shift_id)));

DROP POLICY IF EXISTS "Staff can delete own team bookings" ON public.hall_bookings;
CREATE POLICY "Staff can delete own team bookings" ON public.hall_bookings FOR DELETE TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (private.is_staff(auth.uid()) AND private.is_my_team(auth.uid(), team_number, shift_id)));

DROP POLICY IF EXISTS "Staff can update own team bookings" ON public.hall_bookings;
CREATE POLICY "Staff can update own team bookings" ON public.hall_bookings FOR UPDATE TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (private.is_staff(auth.uid()) AND private.is_my_team(auth.uid(), team_number, shift_id)))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (private.is_staff(auth.uid()) AND private.is_my_team(auth.uid(), team_number, shift_id)));

DROP POLICY IF EXISTS "Staff can read own team transactions" ON public.iron_dollar_transactions;
CREATE POLICY "Staff can read own team transactions" ON public.iron_dollar_transactions FOR SELECT TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (private.is_staff(auth.uid()) AND EXISTS (
      SELECT 1 FROM public.children c
       WHERE c.id = iron_dollar_transactions.child_id
         AND private.is_my_team(auth.uid(), c.team_number, c.shift_id))));

DROP POLICY IF EXISTS "Admins or own staff delete schedule items" ON public.schedule_items;
CREATE POLICY "Admins or own staff delete schedule items" ON public.schedule_items FOR DELETE TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (private.is_staff(auth.uid()) AND created_by = auth.uid() AND private.is_my_team_target(auth.uid(), target_teams)));

DROP POLICY IF EXISTS "Admins or own staff update schedule items" ON public.schedule_items;
CREATE POLICY "Admins or own staff update schedule items" ON public.schedule_items FOR UPDATE TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (private.is_staff(auth.uid()) AND created_by = auth.uid() AND private.is_my_team_target(auth.uid(), target_teams)))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (private.is_staff(auth.uid()) AND created_by = auth.uid() AND private.is_my_team_target(auth.uid(), target_teams)
        AND EXISTS (SELECT 1 FROM public.schedules s
                     WHERE s.id = schedule_items.schedule_id AND s.is_published AND s.deleted_at IS NULL)));

DROP POLICY IF EXISTS "Admins or own-team staff insert schedule items" ON public.schedule_items;
CREATE POLICY "Admins or own-team staff insert schedule items" ON public.schedule_items FOR INSERT TO authenticated
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (private.is_staff(auth.uid()) AND private.is_my_team_target(auth.uid(), target_teams) AND created_by = auth.uid()
        AND EXISTS (SELECT 1 FROM public.schedules s
                     WHERE s.id = schedule_items.schedule_id AND s.is_published AND s.deleted_at IS NULL)));

DROP POLICY IF EXISTS "Staff can delete own team entries" ON public.talent_entries;
CREATE POLICY "Staff can delete own team entries" ON public.talent_entries FOR DELETE TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (private.is_staff(auth.uid()) AND private.is_my_team(auth.uid(), team_number)));

DROP POLICY IF EXISTS "Staff can insert own team entries" ON public.talent_entries;
CREATE POLICY "Staff can insert own team entries" ON public.talent_entries FOR INSERT TO authenticated
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (private.is_staff(auth.uid()) AND private.is_my_team(auth.uid(), team_number)));

DROP POLICY IF EXISTS "Staff can update own team entries" ON public.talent_entries;
CREATE POLICY "Staff can update own team entries" ON public.talent_entries FOR UPDATE TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (private.is_staff(auth.uid()) AND private.is_my_team(auth.uid(), team_number)))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (private.is_staff(auth.uid()) AND private.is_my_team(auth.uid(), team_number)));

DROP POLICY IF EXISTS "Staff read own team talent entries" ON public.talent_entries;
CREATE POLICY "Staff read own team talent entries" ON public.talent_entries FOR SELECT TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (private.is_staff(auth.uid()) AND private.is_my_team(auth.uid(), team_number)));

DROP POLICY IF EXISTS "Staff can delete own team coupes" ON public.train_coupes;
CREATE POLICY "Staff can delete own team coupes" ON public.train_coupes FOR DELETE TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (private.is_staff(auth.uid()) AND private.is_my_team(auth.uid(), team_number, shift_id)));

DROP POLICY IF EXISTS "Staff can insert own team coupes" ON public.train_coupes;
CREATE POLICY "Staff can insert own team coupes" ON public.train_coupes FOR INSERT TO authenticated
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (private.is_staff(auth.uid()) AND private.is_my_team(auth.uid(), team_number, shift_id)));

DROP POLICY IF EXISTS "Staff can read own team coupes" ON public.train_coupes;
CREATE POLICY "Staff can read own team coupes" ON public.train_coupes FOR SELECT TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (private.is_staff(auth.uid()) AND private.is_my_team(auth.uid(), team_number, shift_id)));

DROP POLICY IF EXISTS "Staff can update own team coupes" ON public.train_coupes;
CREATE POLICY "Staff can update own team coupes" ON public.train_coupes FOR UPDATE TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (private.is_staff(auth.uid()) AND private.is_my_team(auth.uid(), team_number, shift_id)))
  WITH CHECK (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (private.is_staff(auth.uid()) AND private.is_my_team(auth.uid(), team_number, shift_id)));

DROP POLICY IF EXISTS "Delete talent media" ON storage.objects;
CREATE POLICY "Delete talent media" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'talent-media' AND (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (private.is_staff(auth.uid()) AND private.is_my_team_folder(auth.uid(), (storage.foldername(name))[1]))
    OR (storage.foldername(name))[1] = ('team-' || private.my_child_team(auth.uid())::text)));

DROP POLICY IF EXISTS "Read talent media" ON storage.objects;
CREATE POLICY "Read talent media" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'talent-media' AND (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (private.is_staff(auth.uid()) AND private.is_my_team_folder(auth.uid(), (storage.foldername(name))[1]))
    OR (storage.foldername(name))[1] = ('team-' || private.my_child_team(auth.uid())::text)));

DROP POLICY IF EXISTS "Upload talent media" ON storage.objects;
CREATE POLICY "Upload talent media" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'talent-media' AND (private.has_role(auth.uid(), 'admin'::public.app_role)
    OR (private.is_staff(auth.uid()) AND private.is_my_team_folder(auth.uid(), (storage.foldername(name))[1]))
    OR (storage.foldername(name))[1] = ('team-' || private.my_child_team(auth.uid())::text)));

-- 3. Функції (змінено лише перевірку «моя команда»; решта як було)
CREATE OR REPLACE FUNCTION public.request_child_move(p_kind text, p_child_1_id uuid, p_child_2_id uuid, p_target_team integer, p_performed_by text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
DECLARE c1 public.children%ROWTYPE; c2 public.children%ROWTYPE; v_mis boolean := false; v_id uuid; v_sum text; v_actor text;
BEGIN
  IF NOT (private.is_staff(auth.uid()) OR private.has_role(auth.uid(), 'admin')) THEN RAISE EXCEPTION 'UNAUTHORIZED_STAFF_ONLY'; END IF;
  IF p_kind NOT IN ('transfer','swap') THEN RAISE EXCEPTION 'INVALID_KIND'; END IF;
  SELECT * INTO c1 FROM public.children WHERE id = p_child_1_id AND deleted_at IS NULL;
  IF c1.id IS NULL THEN RAISE EXCEPTION 'CHILD_NOT_FOUND'; END IF;
  IF p_kind = 'swap' THEN
    SELECT * INTO c2 FROM public.children WHERE id = p_child_2_id AND deleted_at IS NULL;
    IF c2.id IS NULL THEN RAISE EXCEPTION 'CHILDREN_NOT_FOUND'; END IF;
    IF c1.team_number = c2.team_number THEN RAISE EXCEPTION 'SAME_TEAM'; END IF;
    v_mis := c1.gender IN ('boy','girl') AND c2.gender IN ('boy','girl') AND c1.gender <> c2.gender;
  ELSE
    IF p_target_team IS NULL OR p_target_team <= 0 THEN RAISE EXCEPTION 'INVALID_TEAM'; END IF;
    IF c1.team_number = p_target_team THEN RAISE EXCEPTION 'SAME_TEAM'; END IF;
  END IF;
  IF NOT private.has_role(auth.uid(), 'admin') THEN
    IF NOT (private.is_my_team(auth.uid(), c1.team_number, c1.shift_id)
            OR (p_kind = 'swap' AND private.is_my_team(auth.uid(), c2.team_number, c2.shift_id))
            OR (p_kind = 'transfer' AND private.is_my_team(auth.uid(), p_target_team, c1.shift_id))) THEN
      RAISE EXCEPTION 'forbidden_foreign_team_transfer';
    END IF;
  END IF;

  IF private.move_needs_approval(v_mis) THEN
    IF EXISTS (SELECT 1 FROM public.transfer_requests WHERE status = 'pending' AND child_1_id = p_child_1_id
               AND child_2_id IS NOT DISTINCT FROM (CASE WHEN p_kind='swap' THEN p_child_2_id END)) THEN
      RETURN jsonb_build_object('status', 'already_pending');
    END IF;
    v_actor := private.actor_label(auth.uid(), p_performed_by);
    v_sum := CASE WHEN p_kind = 'swap'
      THEN c1.full_name || ' (#' || c1.team_number || ') ⇄ ' || c2.full_name || ' (#' || c2.team_number || ')'
      ELSE c1.full_name || ': #' || c1.team_number || ' → #' || p_target_team END;
    INSERT INTO public.transfer_requests(kind, child_1_id, child_2_id, target_team, summary, gender_mismatch, requested_by, requested_label)
    VALUES (p_kind, p_child_1_id, CASE WHEN p_kind='swap' THEN p_child_2_id END, CASE WHEN p_kind='transfer' THEN p_target_team END, v_sum, v_mis, auth.uid(), v_actor)
    RETURNING id INTO v_id;
    INSERT INTO public.notifications(type, title, message, metadata)
    VALUES ('approval', 'Потрібне підтвердження', v_sum || CASE WHEN v_mis THEN ' · різна стать' ELSE '' END,
            jsonb_build_object('request_id', v_id, 'actor', v_actor, 'actor_id', auth.uid()));
    RETURN jsonb_build_object('status', 'pending', 'request_id', v_id);
  END IF;

  IF p_kind = 'swap' THEN PERFORM public.execute_child_swap(p_child_1_id, p_child_2_id, p_performed_by);
  ELSE PERFORM public.execute_child_transfer(p_child_1_id, p_target_team, p_performed_by); END IF;
  RETURN jsonb_build_object('status', 'done');
END; $function$;

CREATE OR REPLACE FUNCTION public.execute_child_transfer(p_child_id uuid, p_target_team integer, p_performed_by text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
DECLARE v_old_team int; v_child_name text; v_shift uuid; v_actor text;
BEGIN
  IF NOT (private.is_staff(auth.uid()) OR private.has_role(auth.uid(), 'admin')) THEN RAISE EXCEPTION 'UNAUTHORIZED_STAFF_ONLY'; END IF;
  IF p_target_team IS NULL OR p_target_team <= 0 THEN RAISE EXCEPTION 'INVALID_TEAM'; END IF;
  SELECT c.team_number, c.full_name, c.shift_id INTO v_old_team, v_child_name, v_shift FROM public.children c WHERE c.id = p_child_id AND c.deleted_at IS NULL FOR UPDATE;
  IF v_old_team IS NULL THEN RAISE EXCEPTION 'CHILD_NOT_FOUND'; END IF;
  IF NOT private.has_role(auth.uid(), 'admin') AND COALESCE(current_setting('app.move_approved', true), '') <> '1' THEN
    IF NOT (private.is_my_team(auth.uid(), v_old_team, v_shift) OR private.is_my_team(auth.uid(), p_target_team, v_shift)) THEN
      RAISE EXCEPTION 'forbidden_foreign_team_transfer';
    END IF;
    IF private.move_needs_approval(false) THEN RAISE EXCEPTION 'APPROVAL_REQUIRED'; END IF;
  END IF;
  IF v_old_team = p_target_team THEN RETURN FALSE; END IF;
  v_actor := private.actor_label(auth.uid(), p_performed_by);
  UPDATE public.children SET team_number = p_target_team, updated_at = now() WHERE id = p_child_id;
  INSERT INTO public.transfers (child_id, child_full_name, from_team, to_team, performed_by)
  VALUES (p_child_id, v_child_name, v_old_team, p_target_team, v_actor);
  INSERT INTO public.notifications (type, title, message, metadata)
  VALUES ('transfer', 'Переведення', v_child_name || ': команда #' || v_old_team::text || ' → #' || p_target_team::text,
          jsonb_build_object('child_id', p_child_id, 'from_team', v_old_team, 'to_team', p_target_team, 'actor', v_actor, 'actor_id', auth.uid()));
  RETURN TRUE;
END; $function$;

CREATE OR REPLACE FUNCTION public.execute_child_swap(p_child_1_id uuid, p_child_2_id uuid, p_performed_by text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
DECLARE v_team_1 int; v_team_2 int; v_name_1 text; v_name_2 text; v_g1 text; v_g2 text; v_shift_1 uuid; v_shift_2 uuid; v_actor text;
BEGIN
  IF NOT (private.is_staff(auth.uid()) OR private.has_role(auth.uid(), 'admin')) THEN RAISE EXCEPTION 'UNAUTHORIZED_STAFF_ONLY'; END IF;
  IF p_child_1_id = p_child_2_id THEN RAISE EXCEPTION 'SAME_CHILD'; END IF;
  SELECT c.team_number, c.full_name, c.gender, c.shift_id INTO v_team_1, v_name_1, v_g1, v_shift_1 FROM public.children c WHERE c.id = p_child_1_id AND c.deleted_at IS NULL FOR UPDATE;
  SELECT c.team_number, c.full_name, c.gender, c.shift_id INTO v_team_2, v_name_2, v_g2, v_shift_2 FROM public.children c WHERE c.id = p_child_2_id AND c.deleted_at IS NULL FOR UPDATE;
  IF v_team_1 IS NULL OR v_team_2 IS NULL THEN RAISE EXCEPTION 'CHILDREN_NOT_FOUND'; END IF;
  IF v_team_1 = v_team_2 THEN RAISE EXCEPTION 'SAME_TEAM'; END IF;
  IF NOT private.has_role(auth.uid(), 'admin') AND COALESCE(current_setting('app.move_approved', true), '') <> '1' THEN
    IF NOT (private.is_my_team(auth.uid(), v_team_1, v_shift_1) OR private.is_my_team(auth.uid(), v_team_2, v_shift_2)) THEN
      RAISE EXCEPTION 'forbidden_foreign_team_transfer';
    END IF;
    IF private.move_needs_approval(v_g1 IN ('boy','girl') AND v_g2 IN ('boy','girl') AND v_g1 <> v_g2) THEN RAISE EXCEPTION 'APPROVAL_REQUIRED'; END IF;
  END IF;
  v_actor := private.actor_label(auth.uid(), p_performed_by);
  UPDATE public.children SET team_number = v_team_2, updated_at = now() WHERE id = p_child_1_id;
  UPDATE public.children SET team_number = v_team_1, updated_at = now() WHERE id = p_child_2_id;
  INSERT INTO public.transfers (child_id, child_full_name, from_team, to_team, performed_by)
  VALUES (p_child_1_id, v_name_1, v_team_1, v_team_2, v_actor), (p_child_2_id, v_name_2, v_team_2, v_team_1, v_actor);
  INSERT INTO public.notifications (type, title, message, metadata)
  VALUES ('swap', 'Заміна', v_name_1 || ' (#' || v_team_1::text || ') ⇄ ' || v_name_2 || ' (#' || v_team_2::text || ')',
          jsonb_build_object('a', p_child_1_id, 'b', p_child_2_id, 'team_a', v_team_1, 'team_b', v_team_2, 'actor', v_actor, 'actor_id', auth.uid()));
  RETURN TRUE;
END; $function$;

CREATE OR REPLACE FUNCTION public.execute_coupe_swap(p_request_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
DECLARE
  v_req public.coupe_swap_requests%ROWTYPE;
  v_req_seat INT;
  v_req_coupe INT;
  v_child UUID;
  v_is_staff BOOLEAN;
  v_auto BOOLEAN := FALSE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;

  SELECT * INTO v_req FROM public.coupe_swap_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN RETURN FALSE; END IF;
  IF v_req.status = 'rejected' THEN RETURN FALSE; END IF;

  v_child := private.my_child_id(auth.uid());
  v_is_staff := private.has_role(auth.uid(), 'admin')
    OR (private.is_staff(auth.uid()) AND private.is_my_team(auth.uid(), v_req.team_number, v_req.shift_id));

  IF NOT (v_is_staff OR v_child IN (v_req.requester_child_id, v_req.target_child_id)) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT COALESCE(auto_approve_swaps, FALSE) INTO v_auto FROM public.shifts WHERE id = v_req.shift_id;
  v_auto := COALESCE(v_auto, FALSE);

  IF v_req.status <> 'approved'
     AND NOT v_is_staff
     AND NOT v_auto
     AND v_child IS NOT DISTINCT FROM v_req.requester_child_id
     AND v_child IS DISTINCT FROM v_req.target_child_id THEN
    RAISE EXCEPTION 'awaiting_target_consent';
  END IF;

  IF v_req.status = 'approved' THEN RETURN TRUE; END IF;

  -- Serialise swaps per team/trip so two concurrent swaps cannot collide.
  PERFORM pg_advisory_xact_lock(hashtext(COALESCE(v_req.shift_id::text, '') || ':' || v_req.team_number || ':' || v_req.trip_number));

  SELECT seat_number, coupe_number INTO v_req_seat, v_req_coupe
  FROM public.train_coupes
  WHERE child_id = v_req.requester_child_id AND trip_number = v_req.trip_number
  LIMIT 1;

  IF v_req_seat IS NULL THEN RETURN FALSE; END IF;

  IF v_req.target_child_id IS NOT NULL THEN
    -- Temporary NULL seat is excluded from the partial unique index (unlike -1).
    UPDATE public.train_coupes SET seat_number = NULL
     WHERE child_id = v_req.requester_child_id AND trip_number = v_req.trip_number;
    UPDATE public.train_coupes SET seat_number = v_req_seat, coupe_number = v_req_coupe
     WHERE child_id = v_req.target_child_id AND trip_number = v_req.trip_number;
  END IF;
  UPDATE public.train_coupes SET seat_number = v_req.target_seat_number, coupe_number = v_req.target_coupe_number
   WHERE child_id = v_req.requester_child_id AND trip_number = v_req.trip_number;

  UPDATE public.coupe_swap_requests SET status = 'approved' WHERE id = p_request_id;
  RETURN TRUE;
END;
$function$;

CREATE OR REPLACE FUNCTION public.increment_iron_dollars(p_child_id uuid, p_amount integer, p_reason text DEFAULT NULL::text, p_supervisor_id uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_new_balance INT;
  v_team INT;
  v_shift UUID;
  v_balance INT;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  SELECT team_number, shift_id, COALESCE(iron_dollars, 0) INTO v_team, v_shift, v_balance
  FROM public.children WHERE id = p_child_id AND deleted_at IS NULL FOR UPDATE;
  IF v_team IS NULL THEN RAISE EXCEPTION 'child_not_found'; END IF;
  IF NOT (private.has_role(auth.uid(), 'admin') OR (private.is_staff(auth.uid()) AND private.is_my_team(auth.uid(), v_team, v_shift))) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF p_idempotency_key IS NOT NULL AND EXISTS (SELECT 1 FROM public.iron_dollar_transactions WHERE idempotency_key = p_idempotency_key) THEN RETURN v_balance; END IF;
  IF p_amount < 0 AND (v_balance + p_amount) < 0 THEN RAISE EXCEPTION 'insufficient_funds'; END IF;
  BEGIN
    INSERT INTO public.iron_dollar_transactions (child_id, supervisor_user_id, amount_change, balance_after, reason, idempotency_key)
    VALUES (p_child_id, auth.uid(), p_amount, NULL, p_reason, p_idempotency_key);
  EXCEPTION WHEN unique_violation THEN RETURN v_balance;
  END;
  UPDATE public.children SET iron_dollars = COALESCE(iron_dollars, 0) + p_amount, updated_at = NOW()
  WHERE id = p_child_id RETURNING iron_dollars INTO v_new_balance;
  UPDATE public.iron_dollar_transactions SET balance_after = v_new_balance
  WHERE child_id = p_child_id AND balance_after IS NULL AND (p_idempotency_key IS NULL OR idempotency_key = p_idempotency_key);
  RETURN v_new_balance;
END;
$function$;

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import {
  assignedMessage,
  assignmentKey,
  editedMessage,
  groupReminders,
  isUuid,
  kyivParts,
  normalizeText,
  REMINDER_TEXT_BUDGET,
  reminderMessage,
  reminderSlot,
  removedMessage,
  shiftPeople,
  toItem,
  transferredMessage,
  unpinFailureKind,
} from './responsibilities.ts';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const U3 = '33333333-3333-4333-8333-333333333333';
const S1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const S2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

Deno.test('normalizeText trims, unifies newlines and enforces 1..1000 code points', () => {
  assertEquals(normalizeText('  Вода\r\nна ранок\rі обід  '), 'Вода\nна ранок\nі обід');
  assertEquals(normalizeText('a\u0000b\u0007c'), 'abc');
  assertEquals(normalizeText('   \n\t '), null);
  assertEquals(normalizeText(''), null);
  assertEquals(normalizeText(42), null);
  assertEquals(normalizeText(null), null);
  assertEquals(normalizeText('я'.repeat(1000))?.length, 1000);
  assertEquals(normalizeText('я'.repeat(1001)), null);
  // Емодзі — одна кодова точка (як char_length у Postgres), хоча в JS це дві одиниці.
  assertEquals(normalizeText('🙂'.repeat(1000)) !== null, true);
  // NFC: «й» з комбінованим знаком стає одним символом.
  assertEquals(normalizeText('й'), 'й');
});

Deno.test('isUuid accepts only canonical UUIDs', () => {
  assert(isUuid(U1));
  assert(!isUuid('not-a-uuid'));
  assert(!isUuid(`${U1} `));
  assert(!isUuid(123));
});

Deno.test('Kyiv hour follows DST', () => {
  // Зима: UTC+2. 07:00Z = 09:00 Київ.
  assertEquals(kyivParts(new Date('2026-12-01T07:00:00Z')), { date: '2026-12-01', hour: 9 });
  // Літо: UTC+3. 06:00Z = 09:00 Київ.
  assertEquals(kyivParts(new Date('2026-07-01T06:00:00Z')), { date: '2026-07-01', hour: 9 });
  // Після півночі за Києвом — уже наступна дата.
  assertEquals(kyivParts(new Date('2026-12-01T22:30:00Z')), { date: '2026-12-02', hour: 0 });
});

Deno.test('reminderSlot only at 9, 14, 19 Kyiv time', () => {
  assertEquals(reminderSlot(new Date('2026-12-01T07:00:00Z')), '2026-12-01-09');
  assertEquals(reminderSlot(new Date('2026-12-01T12:00:00Z')), '2026-12-01-14');
  assertEquals(reminderSlot(new Date('2026-12-01T17:59:00Z')), '2026-12-01-19');
  assertEquals(reminderSlot(new Date('2026-07-01T16:00:00Z')), '2026-07-01-19');
  assertEquals(reminderSlot(new Date('2026-12-01T08:00:00Z')), null);
  assertEquals(reminderSlot(new Date('2026-07-01T07:00:00Z')), null);
});

Deno.test('messages escape user text and use polite address', () => {
  const evil = '<b>x</b> & <script>';
  const a = assignedMessage('Зміна <1>', evil);
  assertStringIncludes(a, 'Вам назначено відповідальність');
  assertStringIncludes(a, 'Зміна &lt;1&gt;');
  assertStringIncludes(a, '&lt;b&gt;x&lt;/b&gt; &amp; &lt;script&gt;');
  assert(!a.includes('<script>'));
  assertStringIncludes(editedMessage('С', 'нове'), 'Відповідальність змінено');
  assertStringIncludes(transferredMessage('С', 'т'), 'передано іншій людині');
  assertStringIncludes(transferredMessage('С', 'т'), 'Ви більше');
  const r = removedMessage('С', 'стара\nзадача');
  assertStringIncludes(r, 'Відповідальність знято');
  assertStringIncludes(r, '<s>стара\nзадача</s>');
  assertStringIncludes(assignedMessage('', 't'), 'без назви');
});

Deno.test('reminderMessage lists every item and truncates very long lists', () => {
  const m = reminderMessage('Зима', ['Вода', 'Ліхтарики & батарейки']);
  assertStringIncludes(m, 'Нагадування');
  assertStringIncludes(m, '• Вода');
  assertStringIncludes(m, '• Ліхтарики &amp; батарейки');
  const long = Array.from({ length: 10 }, (_, i) => `${i}`.padEnd(1000, 'x'));
  const t = reminderMessage('Зима', long);
  assertStringIncludes(t, '…і ще 7');
  assert(t.length < 4096);
  // Навіть один задовгий пункт показується.
  assertStringIncludes(reminderMessage('З', ['y'.repeat(REMINDER_TEXT_BUDGET + 10)]), '• y');
});

Deno.test('groupReminders: one message per person and shift, only with Telegram and live shift', () => {
  const rows = [
    { staff_user_id: U1, shift_id: S1, text: 'друге', created_at: '2026-12-01T10:00:00Z' },
    { staff_user_id: U1, shift_id: S1, text: 'перше', created_at: '2026-12-01T09:00:00Z' },
    { staff_user_id: U1, shift_id: S2, text: 'інша зміна', created_at: '2026-12-01T09:00:00Z' },
    { staff_user_id: U2, shift_id: S1, text: 'без телеграму', created_at: '2026-12-01T09:00:00Z' },
    { staff_user_id: U3, shift_id: 'gone', text: 'не жива зміна', created_at: '2026-12-01T09:00:00Z' },
  ];
  const chats = new Map([[U1, 101], [U3, 303]]);
  const names = new Map([[S1, 'Зима'], [S2, 'Весна']]);
  const out = groupReminders(rows, chats, names);
  assertEquals(out.length, 2);
  const s1 = out.find((m) => m.shiftId === S1)!;
  assertEquals(s1, { chatId: 101, staffUserId: U1, shiftId: S1, shiftName: 'Зима', texts: ['перше', 'друге'] });
  assertEquals(out.find((m) => m.shiftId === S2)?.texts, ['інша зміна']);
});

Deno.test('groupReminders skips people no longer assigned to the shift', () => {
  const rows = [
    { staff_user_id: U1, shift_id: S1, text: 'досі на зміні', created_at: '2026-12-01T09:00:00Z' },
    { staff_user_id: U2, shift_id: S1, text: 'прибрали зі зміни', created_at: '2026-12-01T09:00:00Z' },
    { staff_user_id: U2, shift_id: S2, text: 'на іншій зміні лишився', created_at: '2026-12-01T09:00:00Z' },
  ];
  const chats = new Map([[U1, 101], [U2, 202]]);
  const names = new Map([[S1, 'Зима'], [S2, 'Весна']]);
  const assigned = new Set([assignmentKey(S1, U1), assignmentKey(S2, U2)]);
  const out = groupReminders(rows, chats, names, assigned);
  assertEquals(out.map((m) => [m.staffUserId, m.shiftId, m.texts]), [
    [U1, S1, ['досі на зміні']],
    [U2, S2, ['на іншій зміні лишився']],
  ]);
  assertEquals(groupReminders(rows, chats, names, new Set()).length, 0);
});

Deno.test('unpinFailureKind: already unpinned is success, blocked is final, transient is retried', () => {
  assertEquals(unpinFailureKind(400, 'Bad Request: message to unpin not found'), 'gone');
  assertEquals(unpinFailureKind(400, 'Bad Request: message not found'), 'gone');
  assertEquals(unpinFailureKind(400, 'Bad Request: chat not found'), 'fatal');
  assertEquals(unpinFailureKind(403, 'Forbidden: bot was blocked by the user'), 'fatal');
  assertEquals(unpinFailureKind(429, 'Too Many Requests: retry after 1'), 'retry');
  assertEquals(unpinFailureKind(502, 'Bad Gateway'), 'retry');
  assertEquals(unpinFailureKind(null, 'network_error'), 'retry');
});

Deno.test('shiftPeople: active supervisors and ducklings, deduped with teams, sorted by name', () => {
  const assignments = [
    { staff_user_id: U1, team_number: 5 },
    { staff_user_id: U1, team_number: 2 },
    { staff_user_id: U1, team_number: 5 },
    { staff_user_id: U2, team_number: 3 },
    { staff_user_id: U3, team_number: 4 },
    { staff_user_id: 'doc', team_number: 1 },
    { staff_user_id: 'off', team_number: 1 },
    { staff_user_id: 'missing', team_number: 1 },
  ];
  const members = [
    { user_id: U1, full_name: 'Яковенко Ірина', kind: 'supervisor', is_active: true },
    { user_id: U2, full_name: 'Єрмоленко Петро', kind: 'duckling', is_active: true },
    { user_id: U3, full_name: 'Іваненко Ганна', kind: 'supervisor', is_active: true },
    { user_id: 'doc', full_name: 'Лікар', kind: 'doctor', is_active: true },
    { user_id: 'off', full_name: 'Вимкнений', kind: 'supervisor', is_active: false },
  ];
  const people = shiftPeople(assignments, members, new Set([U2]));
  assertEquals(people.map((p) => p.full_name), ['Єрмоленко Петро', 'Іваненко Ганна', 'Яковенко Ірина']);
  assertEquals(people[2], { user_id: U1, full_name: 'Яковенко Ірина', kind: 'supervisor', teams: [2, 5], has_telegram: false });
  assertEquals(people[0].has_telegram, true);
  assertEquals(people[0].kind, 'duckling');
});

Deno.test('toItem keeps row data and falls back for a missing member', () => {
  const row = { id: U3, shift_id: S1, staff_user_id: U1, text: 't', created_at: 'c', updated_at: 'u' };
  assertEquals(toItem(row, { user_id: U1, full_name: 'Ірина', kind: 'doctor', is_active: true }, true), {
    id: U3, shift_id: S1, staff_user_id: U1, text: 't', full_name: 'Ірина', kind: 'doctor', has_telegram: true, created_at: 'c', updated_at: 'u',
  });
  const fallback = toItem(row, undefined, false);
  assertEquals(fallback.full_name, 'Невідомий працівник');
  assertEquals(fallback.kind, 'supervisor');
});

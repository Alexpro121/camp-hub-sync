import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ShiftResponsibilities from './ShiftResponsibilities';
import type { Item, Person } from '@/lib/responsibilitiesApi';

const SHIFT = '11111111-1111-4111-8111-111111111111';
const IVAN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OLHA = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PETRO = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const { calls, state, toast } = vi.hoisted(() => ({
  calls: [] as Record<string, unknown>[],
  state: {
    items: [] as Item[], notified: true, noStaff: false,
    fail: {} as Record<string, string>,
    gate: null as Promise<void> | null,
  },
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

const staff: Person[] = [
  { user_id: IVAN, full_name: 'Іван Петренко', kind: 'supervisor', teams: [1], has_telegram: true },
  { user_id: OLHA, full_name: "Ольга Мар'яненко", kind: 'duckling', teams: [2, 3], has_telegram: true },
  { user_id: PETRO, full_name: 'Петро Сидоренко', kind: 'supervisor', teams: [3], has_telegram: false },
];
const person = (id: string) => staff.find((p) => p.user_id === id)!;
const toItem = (id: string, userId: string, text: string): Item => ({
  id, shift_id: SHIFT, staff_user_id: userId, text, full_name: person(userId).full_name, kind: person(userId).kind,
  has_telegram: person(userId).has_telegram, created_at: '2026-11-29T09:00:00Z', updated_at: '2026-11-29T09:00:00Z',
});

vi.mock('sonner', () => ({ toast }));
vi.mock('@/lib/responsibilitiesApi', async (orig) => ({
  ...(await orig<typeof import('@/lib/responsibilitiesApi')>()),
  respErr: () => 'err',
  respCall: async (body: Record<string, unknown>) => {
    calls.push(body);
    if (body.action !== 'list' && state.gate) await state.gate;
    const code = state.fail[body.action as string];
    if (code) throw new Error(code);
    switch (body.action) {
      case 'list': return { shift: { id: SHIFT, name: 'Зимова' }, items: state.items, staff: state.noStaff ? [] : staff };
      case 'create': {
        const item = toItem('new-1', body.staff_user_id as string, body.text as string);
        state.items = [...state.items, item];
        return { item, notified: state.notified && item.has_telegram };
      }
      case 'update': {
        state.items = state.items.map((i) => (i.id === body.id ? { ...i, text: body.text as string } : i));
        const item = state.items.find((i) => i.id === body.id);
        return { item, notified: true };
      }
      case 'reassign': {
        state.items = state.items.map((i) => (i.id === body.id ? toItem(i.id, body.staff_user_id as string, i.text) : i));
        const item = state.items.find((i) => i.id === body.id);
        return { item, notified: !!item?.has_telegram };
      }
      case 'remove': state.items = state.items.filter((i) => i.id !== body.id); return { ok: true, notified: true };
      default: throw new Error('bad_request');
    }
  },
}));

beforeEach(() => {
  calls.length = 0;
  state.items = [];
  state.notified = true;
  state.noStaff = false;
  state.fail = {};
  state.gate = null;
  Object.values(toast).forEach((f) => f.mockClear());
});

describe('shift responsibilities', () => {
  it('renders who is responsible for what, with line breaks and the no-Telegram warning', async () => {
    state.items = [toItem('r1', IVAN, 'Зарядка о 8:00\nПеревірка кімнат'), toItem('r2', PETRO, 'Обід')];
    render(<ShiftResponsibilities shiftId={SHIFT} shiftName="Зимова" />);
    expect(await screen.findByText('Хто за що відповідає')).toBeTruthy();
    const first = screen.getByText(/Зарядка о 8:00/);
    expect(first.textContent).toBe('Зарядка о 8:00\nПеревірка кімнат');
    expect(first.className).toContain('whitespace-pre-wrap');
    expect(screen.getByText('Іван Петренко')).toBeTruthy();
    const items = screen.getAllByRole('listitem');
    expect(within(items[0]).queryByText(/без Telegram/)).toBeNull();
    expect(within(items[1]).getByText(/без Telegram — повідомлення не надходять/)).toBeTruthy();
    expect(calls[0]).toEqual({ action: 'list', shift_id: SHIFT });
  });

  it('shows an empty state', async () => {
    render(<ShiftResponsibilities shiftId={SHIFT} />);
    expect(await screen.findByText(/ще нікому не назначено/)).toBeTruthy();
  });

  it('assigns a task: text → choose person → search → pick → Назначити', async () => {
    render(<ShiftResponsibilities shiftId={SHIFT} shiftName="Зимова" />);
    fireEvent.click(await screen.findByRole('button', { name: /Назначити задачу/ }));
    const dialog = await screen.findByRole('dialog');
    const choose = within(dialog).getByRole('button', { name: /Обрати людину/ }) as HTMLButtonElement;
    expect(choose.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('За що відповідає людина'), { target: { value: '  Вечірній відбій\r\nо 22:00  ' } });
    expect(choose.disabled).toBe(false);
    fireEvent.click(choose);

    const assign = within(dialog).getByRole('button', { name: /^Назначити$/ }) as HTMLButtonElement;
    expect(assign.disabled).toBe(true);
    expect(within(dialog).getAllByRole('radio')).toHaveLength(3);
    // Пошук не залежить від регістру й виду апострофа.
    fireEvent.change(within(dialog).getByPlaceholderText('Пошук за ПІБ'), { target: { value: 'марʼян' } });
    const radios = within(dialog).getAllByRole('radio');
    expect(radios).toHaveLength(1);
    fireEvent.click(radios[0]);
    expect(radios[0].getAttribute('aria-checked')).toBe('true');
    expect(assign.disabled).toBe(false);
    fireEvent.click(assign);

    await waitFor(() => expect(calls).toContainEqual({ action: 'create', shift_id: SHIFT, staff_user_id: OLHA, text: 'Вечірній відбій\nо 22:00' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Відповідальність назначено'));
    expect(toast.warning).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByText("Ольга Мар'яненко")).toBeTruthy();
    expect(calls.filter((c) => c.action === 'list')).toHaveLength(2);
  });

  it('warns when the assigned person has no Telegram', async () => {
    render(<ShiftResponsibilities shiftId={SHIFT} />);
    fireEvent.click(await screen.findByRole('button', { name: /Назначити задачу/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('За що відповідає людина'), { target: { value: 'Аптечка' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /Обрати людину/ }));
    fireEvent.click(within(dialog).getByRole('radio', { name: /Петро Сидоренко/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: /^Назначити$/ }));
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith('Петро Сидоренко не має Telegram — повідомлення не надіслано'));
  });

  it('edits the text', async () => {
    state.items = [toItem('r1', IVAN, 'Зарядка')];
    render(<ShiftResponsibilities shiftId={SHIFT} />);
    fireEvent.click(await screen.findByRole('button', { name: /Редагувати/ }));
    const dialog = await screen.findByRole('dialog');
    const field = within(dialog).getByLabelText('За що відповідає людина') as HTMLTextAreaElement;
    expect(field.value).toBe('Зарядка');
    const save = within(dialog).getByRole('button', { name: /Зберегти/ }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(field, { target: { value: 'Зарядка о 7:30' } });
    fireEvent.click(save);
    await waitFor(() => expect(calls).toContainEqual({ action: 'update', id: 'r1', text: 'Зарядка о 7:30' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Відповідальність змінено'));
    expect(await screen.findByText('Зарядка о 7:30')).toBeTruthy();
  });

  it('reassigns to another person from the same list (current person disabled)', async () => {
    state.items = [toItem('r1', IVAN, 'Зарядка')];
    render(<ShiftResponsibilities shiftId={SHIFT} />);
    fireEvent.click(await screen.findByRole('button', { name: /Переназначити/ }));
    const dialog = await screen.findByRole('dialog');
    const current = within(dialog).getByRole('radio', { name: /Іван Петренко/ }) as HTMLButtonElement;
    expect(current.disabled).toBe(true);
    expect(current.textContent).toContain('зараз відповідає');
    const submit = within(dialog).getByRole('button', { name: /^Переназначити$/ }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('radio', { name: /Ольга/ }));
    fireEvent.click(submit);
    await waitFor(() => expect(calls).toContainEqual({ action: 'reassign', id: 'r1', staff_user_id: OLHA }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Відповідальність переназначено'));
    expect(await screen.findByText("Ольга Мар'яненко")).toBeTruthy();
  });

  it('removes only after confirmation', async () => {
    state.items = [toItem('r1', IVAN, 'Зарядка')];
    render(<ShiftResponsibilities shiftId={SHIFT} />);
    fireEvent.click(await screen.findByRole('button', { name: /Зняти/ }));
    const alert = await screen.findByRole('alertdialog');
    expect(calls.some((c) => c.action === 'remove')).toBe(false);
    fireEvent.click(within(alert).getByRole('button', { name: 'Скасувати' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(calls.some((c) => c.action === 'remove')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: /Зняти/ }));
    const again = await screen.findByRole('alertdialog');
    fireEvent.click(within(again).getByRole('button', { name: /Зняти/ }));
    await waitFor(() => expect(calls).toContainEqual({ action: 'remove', id: 'r1' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Відповідальність знято'));
    expect(await screen.findByText(/ще нікому не назначено/)).toBeTruthy();
  });

  it('explains when nobody is assigned to the shift yet', async () => {
    state.noStaff = true;
    render(<ShiftResponsibilities shiftId={SHIFT} />);
    fireEvent.click(await screen.findByRole('button', { name: /Назначити задачу/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('За що відповідає людина'), { target: { value: 'Аптечка' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /Обрати людину/ }));
    expect(within(dialog).getByText('На цю зміну ще не додано супровід')).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: /^Назначити$/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('names the person in action button labels for screen readers', async () => {
    state.items = [toItem('r1', IVAN, 'Зарядка'), toItem('r2', OLHA, 'Обід')];
    render(<ShiftResponsibilities shiftId={SHIFT} />);
    expect(await screen.findByRole('button', { name: 'Редагувати: Іван Петренко — Зарядка' })).toBeTruthy();
    expect(screen.getByRole('button', { name: "Зняти: Ольга Мар'яненко — Обід" })).toBeTruthy();
  });

  it('does not promise a Telegram message when removing from someone without Telegram', async () => {
    state.items = [toItem('r1', PETRO, 'Обід'), toItem('r2', IVAN, 'Зарядка')];
    render(<ShiftResponsibilities shiftId={SHIFT} />);
    fireEvent.click(await screen.findByRole('button', { name: /Зняти: Петро/ }));
    const alert = await screen.findByRole('alertdialog');
    expect(alert.textContent).toContain('Повідомлення не надійде — людина без Telegram.');
    expect(alert.textContent).not.toContain('отримає повідомлення');
    fireEvent.click(within(alert).getByRole('button', { name: 'Скасувати' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: /Зняти: Іван/ }));
    expect((await screen.findByRole('alertdialog')).textContent).toContain('Людина отримає повідомлення в Telegram.');
  });

  it('keeps the sheet open while the request runs', async () => {
    state.items = [toItem('r1', IVAN, 'Зарядка')];
    let release!: () => void;
    state.gate = new Promise<void>((r) => { release = r; });
    render(<ShiftResponsibilities shiftId={SHIFT} />);
    fireEvent.click(await screen.findByRole('button', { name: /Редагувати/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('За що відповідає людина'), { target: { value: 'Зарядка о 7:30' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /Зберегти/ }));
    await waitFor(() => expect(calls.some((c) => c.action === 'update')).toBe(true));
    const close = within(dialog).getByRole('button', { name: 'Закрити' }) as HTMLButtonElement;
    expect(close.disabled).toBe(true);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeTruthy();
    release();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(toast.success).toHaveBeenCalledWith('Відповідальність змінено');
  });

  it('reloads the list and closes the sheet when the item is already gone', async () => {
    state.items = [toItem('r1', IVAN, 'Зарядка')];
    render(<ShiftResponsibilities shiftId={SHIFT} />);
    fireEvent.click(await screen.findByRole('button', { name: /Редагувати/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('За що відповідає людина'), { target: { value: 'Інше' } });
    // Інший адмін тим часом зняв цю відповідальність.
    state.items = [];
    state.fail = { update: 'not_found' };
    fireEvent.click(within(dialog).getByRole('button', { name: /Зберегти/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('err'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByText(/ще нікому не назначено/)).toBeTruthy();
    expect(calls.filter((c) => c.action === 'list')).toHaveLength(2);
  });

  it('reloads people after not_on_shift and drops the stale pick', async () => {
    render(<ShiftResponsibilities shiftId={SHIFT} />);
    fireEvent.click(await screen.findByRole('button', { name: /Назначити задачу/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('За що відповідає людина'), { target: { value: 'Аптечка' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /Обрати людину/ }));
    fireEvent.click(within(dialog).getByRole('radio', { name: /Петро Сидоренко/ }));
    // Людину прибрали зі зміни в іншому вікні.
    state.noStaff = true;
    state.fail = { create: 'not_on_shift' };
    fireEvent.click(within(dialog).getByRole('button', { name: /^Назначити$/ }));
    await waitFor(() => expect(within(dialog).getByText('На цю зміну ще не додано супровід')).toBeTruthy());
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: /^Назначити$/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(calls.filter((c) => c.action === 'list')).toHaveLength(2);
  });
});

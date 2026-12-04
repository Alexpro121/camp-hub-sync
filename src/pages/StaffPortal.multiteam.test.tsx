import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import StaffPortal from './StaffPortal';
import { getSessionMeta } from '@/lib/session';

const { call, getUser, toastSuccess, toastError } = vi.hoisted(() => ({
  call: vi.fn(), getUser: vi.fn(), toastSuccess: vi.fn(), toastError: vi.fn(),
}));

// Будь-який запит до бази в панелі повертає порожню відповідь.
vi.mock('@/integrations/supabase/client', () => {
  const chain: unknown = new Proxy(() => chain, {
    get: (_t, prop) => (prop === 'then'
      ? (resolve: (v: unknown) => void) => resolve({ data: null, error: null, count: 0 })
      : () => chain),
  });
  return {
    supabase: {
      auth: { getUser },
      from: () => chain,
      channel: () => ({ on: () => ({ subscribe: () => ({}) }) }),
      removeChannel: vi.fn(),
    },
  };
});
vi.mock('sonner', async (orig) => ({ ...(await orig<typeof import('sonner')>()), toast: { success: toastSuccess, error: toastError } }));
vi.mock('@/lib/staffApi', () => ({ staffCall: call, staffErr: () => 'Помилка', KIND_LABEL: {}, compressAvatar: vi.fn(), initials: () => 'ТС' }));
vi.mock('@/lib/staffTheme', () => ({ useStaffTheme: () => ['dark', vi.fn()] }));
vi.mock('@/components/ui/loader', () => ({ FullScreenLoader: () => <div role="status">Завантаження</div> }));
vi.mock('@/hooks/useAggressiveFairUnlock', () => ({ useAggressiveFairUnlock: () => ({ hasFairAccess: false, isLiveFairRunning: false }) }));
// Вкладки панелі: показують, з якою командою й зміною вони змонтовані.
vi.mock('@/components/supervisor/TeamsView', async () => {
  const { getSessionMeta: meta } = await import('@/lib/session');
  return { default: ({ myTeam }: { myTeam: number }) => <div data-testid="teams-view">{`${myTeam}:${meta()?.shiftId}`}</div> };
});
vi.mock('@/components/supervisor/TransfersView', () => ({ default: () => null }));
vi.mock('@/components/supervisor/NotificationsView', () => ({ default: () => null }));
vi.mock('@/components/supervisor/IronBank', () => ({ default: () => null }));
vi.mock('@/components/schedule/ScheduleView', () => ({ default: () => null }));
vi.mock('@/components/supervisor/SupervisorTour', () => ({ default: () => null, tourStorageKey: (t: number) => `tour:${t}` }));

const shift = (id: string, name: string, start_date: string, end_date: string) =>
  ({ id, name, shift_type: 'regular', shift_category: null, start_date, end_date });
const stats = { children: 10, iron_total: 0, transfers: 0, talents: 0 };
const SHORT = { id: 'a-short', team_number: 6, shift: shift('s-short', 'Коротка зміна 03.12–08.12', '2026-12-03', '2026-12-08'), stats };
const LONG = { id: 'a-long', team_number: 8, shift: shift('s-long', 'Довга зміна 03.12–14.12', '2026-12-03', '2026-12-14'), stats };
const OLD = { id: 'a-old', team_number: 3, shift: shift('s-old', 'Осіння зміна', '2026-11-01', '2026-11-10'), stats };
type A = typeof SHORT;

const cabinetWith = (assignments: A[]) =>
  ({ full_name: 'Коваль Олена', login: 'olena', kind: 'supervisor', phone: null, telegram: null, avatar_url: null, assignments });

const serve = (assignments: A[], failFor?: string) => {
  call.mockImplementation(async (body: { action: string; assignment_id?: string }) => {
    if (body.action === 'cabinet') return cabinetWith(assignments);
    if (body.action === 'enter_shift') {
      if (body.assignment_id === failFor) throw new Error('forbidden');
      const a = assignments.find((x) => x.id === body.assignment_id)!;
      return { team: a.team_number, shift_id: a.shift.id };
    }
    return {};
  });
};

beforeAll(() => {
  // Radix Popper у jsdom
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-05T10:00:00Z'));
  call.mockReset(); toastSuccess.mockReset(); toastError.mockReset();
  getUser.mockResolvedValue({ data: { user: { id: 'staff-user' } } });
  localStorage.clear();
});
afterEach(() => { vi.useRealTimers(); });

/** Відкрити кабінет і ввійти в першу поточну зміну (коротку, команда №6). */
const enterShortShift = async () => {
  render(<MemoryRouter><StaffPortal /></MemoryRouter>);
  await waitFor(() => expect(screen.getByRole('heading', { name: 'Коваль Олена' })).toBeVisible());
  fireEvent.click(screen.getAllByRole('button', { name: /Увійти в зміну/ })[0]);
  await waitFor(() => expect(screen.getByTestId('teams-view')).toHaveTextContent('6:s-short'));
  expect(screen.getByText('#6')).toBeVisible();
};

const openSwitcher = async () => {
  fireEvent.keyDown(screen.getByRole('button', { name: 'Перемкнути команду' }), { key: 'Enter' });
  return screen.findByRole('menu');
};

it('hides the team switcher when the supervisor has a single assignment', async () => {
  serve([SHORT, OLD]);
  await enterShortShift();
  expect(screen.queryByRole('button', { name: 'Перемкнути команду' })).not.toBeInTheDocument();
});

it('hints in the cabinet and shows the switcher with both current teams, marking the current one', async () => {
  serve([SHORT, LONG]);
  render(<MemoryRouter><StaffPortal /></MemoryRouter>);
  await waitFor(() => expect(screen.getByText(/Ви ведете 2 команди одночасно/)).toBeVisible());
  fireEvent.click(screen.getAllByRole('button', { name: /Увійти в зміну/ })[0]);
  await waitFor(() => expect(screen.getByText('#6')).toBeVisible());

  const menu = await openSwitcher();
  const current = within(menu).getByRole('menuitem', { name: 'Команда #6 · Коротка зміна 03.12–08.12' });
  expect(current).toHaveAttribute('aria-disabled', 'true');
  expect(current).toHaveAttribute('aria-current', 'true');
  expect(within(menu).getByRole('menuitem', { name: 'Команда #8 · Довга зміна 03.12–14.12' })).not.toHaveAttribute('aria-disabled');
});

it('does not list assignments from a finished shift', async () => {
  serve([SHORT, LONG, OLD]);
  await enterShortShift();
  const menu = await openSwitcher();
  expect(within(menu).getAllByRole('menuitem')).toHaveLength(2);
  expect(within(menu).queryByRole('menuitem', { name: /Команда #3/ })).not.toBeInTheDocument();
});

it('switches to the other team in place via enter_shift and remounts the panel on it', async () => {
  serve([SHORT, LONG]);
  await enterShortShift();
  const menu = await openSwitcher();
  fireEvent.click(within(menu).getByRole('menuitem', { name: /Команда #8/ }));

  await waitFor(() => expect(screen.getByText('#8')).toBeVisible());
  expect(call).toHaveBeenCalledWith({ action: 'enter_shift', assignment_id: 'a-long' });
  expect(screen.getByTestId('teams-view')).toHaveTextContent('8:s-long');
  expect(localStorage.getItem('helpsuprov:supervisor-team')).toBe('8');
  expect(getSessionMeta()?.shiftId).toBe('s-long');
  expect(toastSuccess).toHaveBeenCalledWith('Команда #8 · Довга зміна 03.12–14.12');
  // Без повернення в кабінет
  expect(screen.queryByRole('heading', { name: 'Коваль Олена' })).not.toBeInTheDocument();
});

it('keeps the current team and shows an error when switching fails', async () => {
  serve([SHORT, LONG], 'a-long');
  await enterShortShift();
  const menu = await openSwitcher();
  fireEvent.click(within(menu).getByRole('menuitem', { name: /Команда #8/ }));

  await waitFor(() => expect(toastError).toHaveBeenCalledWith('Не вдалося перемкнути команду. Спробуйте ще раз'));
  expect(screen.getByText('#6')).toBeVisible();
  expect(screen.getByTestId('teams-view')).toHaveTextContent('6:s-short');
  expect(localStorage.getItem('helpsuprov:supervisor-team')).toBe('6');
  expect(getSessionMeta()?.shiftId).toBe('s-short');
  expect(toastSuccess).not.toHaveBeenCalled();
});

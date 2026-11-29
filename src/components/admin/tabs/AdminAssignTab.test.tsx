import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import AdminAssignTab from './AdminAssignTab';

const { ctx } = vi.hoisted(() => ({ ctx: { shifts: [] as Record<string, unknown>[], loading: false } }));

vi.mock('@/context/ActiveShiftContext', () => ({ useActiveShift: () => ctx }));
vi.mock('@/components/admin/responsibilities/ShiftResponsibilities', () => ({
  default: ({ shiftId, shiftName }: { shiftId: string; shiftName?: string }) => <div data-testid="resp">{shiftId}|{shiftName}</div>,
}));

const iso = (days: number) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);
const shift = (id: string, name: string, start: number, end: number, extra: Record<string, unknown> = {}) => ({
  id, name, start_date: iso(start), end_date: iso(end), shift_type: 'long', shift_category: 'long', assigned_teams: [1, 2], deleted_at: null, ...extra,
});

beforeEach(() => {
  ctx.loading = false;
  ctx.shifts = [
    shift('up', 'Зимова', 10, 22),
    shift('now', 'Осіння', -3, 9),
    shift('old', 'Літня', -60, -48),
    shift('gone', 'Видалена', -1, 5, { deleted_at: '2026-11-01T00:00:00Z' }),
  ];
});

describe('admin assign tab', () => {
  it('lists the same shifts as the Зміни tab with past ones hidden behind a toggle', () => {
    render(<AdminAssignTab />);
    expect(screen.getByRole('button', { name: /Зимова/ }).textContent).toContain('Майбутня');
    expect(screen.getByRole('button', { name: /Осіння/ }).textContent).toContain('Активна');
    expect(screen.queryByText('Літня')).toBeNull();
    expect(screen.queryByText('Видалена')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Минулі зміни (1)' }));
    expect(screen.getByRole('button', { name: /Літня/ }).textContent).toContain('Завершена');
  });

  it('opens a shift with its responsibilities and goes back to the list', () => {
    render(<AdminAssignTab />);
    fireEvent.click(screen.getByRole('button', { name: /Осіння/ }));
    expect(screen.getByTestId('resp').textContent).toBe('now|Осіння');
    fireEvent.click(screen.getByRole('button', { name: /Усі зміни/ }));
    expect(screen.queryByTestId('resp')).toBeNull();
    expect(screen.getByRole('button', { name: /Зимова/ })).toBeTruthy();
  });

  it('shows a newly created shift automatically when the context updates', () => {
    const { rerender } = render(<AdminAssignTab />);
    expect(screen.queryByText('Нова зміна')).toBeNull();
    ctx.shifts = [shift('fresh', 'Нова зміна', 30, 42), ...ctx.shifts];
    rerender(<AdminAssignTab />);
    expect(screen.getByRole('button', { name: /Нова зміна/ })).toBeTruthy();
  });
});

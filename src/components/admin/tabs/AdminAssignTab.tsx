import { useEffect, useState } from 'react';
import { ArrowLeft, Calendar, ChevronDown, ChevronRight } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useActiveShift } from '@/context/ActiveShiftContext';
import { shiftStatus } from '@/lib/shift';
import { teamsOf } from '@/lib/shift-resolver';
import { SHIFT_LABELS } from '@/components/admin/tabs/shared';
import ShiftResponsibilities from '@/components/admin/responsibilities/ShiftResponsibilities';
import type { Shift, ShiftType } from '@/types/app';

type Status = ReturnType<typeof shiftStatus>;
const STATUS_META: Record<Status, { label: string; cls: string }> = {
  active:   { label: 'Активна',   cls: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40' },
  upcoming: { label: 'Майбутня',  cls: 'bg-sky-500/20 text-sky-300 border-sky-500/40' },
  finished: { label: 'Завершена', cls: 'bg-white/5 text-slate-400 border-white/10' },
};

const typeLabel = (s: Shift) => SHIFT_LABELS[(s.shift_category ?? s.shift_type) as ShiftType] ?? SHIFT_LABELS[s.shift_type];

/**
 * Вкладка «Назначити»: ті самі зміни, що й у «Зміни» (список із контексту оновлюється в реальному часі,
 * тож нова зміна з'являється тут сама). Обрали зміну — бачимо й назначаємо відповідальності.
 */
export default function AdminAssignTab() {
  const { shifts, loading } = useActiveShift();
  const [openId, setOpenId] = useState<string | null>(null);
  const [showPast, setShowPast] = useState(false);

  const live = shifts.filter((s) => !s.deleted_at);
  const opened = openId ? live.find((s) => s.id === openId) ?? null : null;

  // Зміну видалили, поки її було відкрито, — повертаємось до списку.
  useEffect(() => { if (openId && !loading && !opened) setOpenId(null); }, [openId, opened, loading]);

  if (opened) {
    const status = shiftStatus(opened);
    return (
      <div className="space-y-3 pt-1">
        <Button variant="ghost" className="min-h-11 gap-2 px-2 text-sm text-muted-foreground" onClick={() => setOpenId(null)}>
          <ArrowLeft className="size-4 text-primary" /> Усі зміни
        </Button>
        <div className="rounded-2xl border border-white/10 bg-[#0F1523]/80 p-3.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <h2 className="min-w-0 truncate text-base font-bold text-white">{opened.name}</h2>
            <Badge className={`h-4 border px-1.5 py-0 text-[9px] ${STATUS_META[status].cls}`}>{STATUS_META[status].label}</Badge>
          </div>
          <p className="mt-0.5 text-xs text-slate-400">{typeLabel(opened)} · {opened.start_date} → {opened.end_date}</p>
        </div>
        <ShiftResponsibilities key={opened.id} shiftId={opened.id} shiftName={opened.name} />
      </div>
    );
  }

  const finished = live.filter((s) => shiftStatus(s) === 'finished');
  const visible = live.filter((s) => showPast || shiftStatus(s) !== 'finished');

  return (
    <div className="space-y-4">
      <div className="pt-2">
        <h2 className="text-xl font-bold">Назначити</h2>
        <p className="mt-0.5 text-xs text-muted-foreground">Оберіть зміну, щоб побачити, хто за що відповідає, і назначити задачу.</p>
      </div>
      {loading && live.length === 0 ? (
        <div className="space-y-2" role="status" aria-label="Завантаження змін">
          <div className="h-20 animate-pulse rounded-2xl bg-muted" />
          <div className="h-20 animate-pulse rounded-2xl bg-muted" />
        </div>
      ) : live.length === 0 ? (
        <p className="py-5 text-sm text-muted-foreground">Немає зареєстрованих змін</p>
      ) : (
        <div className="space-y-2">
          {visible.map((s) => {
            const status = shiftStatus(s);
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => setOpenId(s.id)}
                className="grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 rounded-2xl border border-white/10 bg-[#0F1523]/80 p-3.5 text-left shadow-sm transition-colors hover:border-white/20 active:scale-[0.99] motion-reduce:transform-none"
              >
                <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-[#FA5A15]/30 bg-[#FA5A15]/15">
                  <Calendar className="size-4 text-[#FA5A15]" />
                </span>
                <span className="min-w-0">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-sm font-bold text-white">{s.name}</span>
                    <Badge className={`h-4 border px-1.5 py-0 text-[9px] ${STATUS_META[status].cls}`}>{STATUS_META[status].label}</Badge>
                  </span>
                  <span className="mt-0.5 block text-xs text-slate-400">{typeLabel(s)} · {s.start_date} → {s.end_date}</span>
                  <span className="block text-[11px] text-slate-500">Команди: {teamsOf(s).join(', ') || '—'}</span>
                </span>
                <ChevronRight className="size-4 shrink-0 text-slate-500" />
              </button>
            );
          })}
          {finished.length > 0 && (
            <Button variant="ghost" className="min-h-11 w-full justify-center text-muted-foreground" onClick={() => setShowPast((v) => !v)}>
              <ChevronDown className={showPast ? 'rotate-180' : ''} /> {showPast ? 'Сховати минулі' : `Минулі зміни (${finished.length})`}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

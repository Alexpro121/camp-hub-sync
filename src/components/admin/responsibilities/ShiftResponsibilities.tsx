import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, Check, ClipboardList, Loader2, Pencil, Plus, Repeat2, Search, Trash2, UserRound } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import FormSheet from '@/components/ui/form-sheet';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { KIND_LABEL } from '@/lib/staffApi';
import {
  RESP_TEXT_MAX, normalizeRespText, respCall, respErr, respTextLength,
  type Item, type ListResult, type MutateResult, type Person,
} from '@/lib/responsibilitiesApi';

/** Порівняння ПІБ без різниці в регістрі, апострофах і зайвих пробілах (як у ShiftEditDialog). */
const nameKey = (s: string) => s.normalize('NFC').toLowerCase().replace(/[’ʼ`']/g, "'").replace(/\s+/g, ' ').trim();

const textOk = (s: string) => {
  const n = respTextLength(normalizeRespText(s));
  return n >= 1 && n <= RESP_TEXT_MAX;
};

/** Попередження, якщо людина не отримала повідомлення в Telegram. */
const warnNotNotified = (name: string, hasTelegram: boolean) => {
  toast.warning(hasTelegram
    ? `Не вдалося надіслати повідомлення в Telegram (${name})`
    : `${name} не має Telegram — повідомлення не надіслано`);
};

/** Коди помилок, після яких дані на екрані застаріли й список треба перечитати. */
const STALE_CODES = new Set(['not_found', 'not_on_shift', 'conflict']);

/** Коротка назва задачі для підпису кнопок (щоб читач екрана розрізняв однакові кнопки). */
const shortText = (s: string) => {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > 40 ? `${one.slice(0, 40)}…` : one;
};

interface Props { shiftId: string; shiftName?: string }

type SheetState =
  | { mode: 'assign' }
  | { mode: 'edit'; item: Item }
  | { mode: 'reassign'; item: Item }
  | null;

export default function ShiftResponsibilities({ shiftId, shiftName }: Props) {
  const [data, setData] = useState<ListResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [sheet, setSheet] = useState<SheetState>(null);
  const [removeTarget, setRemoveTarget] = useState<Item | null>(null);
  const [removing, setRemoving] = useState(false);
  const reqId = useRef(0);

  const load = useCallback(async (silent = false) => {
    const id = ++reqId.current;
    if (!silent) { setLoading(true); setFailed(false); }
    try {
      const res = await respCall<ListResult>({ action: 'list', shift_id: shiftId });
      if (id !== reqId.current) return;
      setData(res); setFailed(false);
    } catch (e) {
      if (id !== reqId.current) return;
      toast.error(respErr(e));
      if (!silent) setFailed(true);
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }, [shiftId]);

  useEffect(() => {
    setData(null); setSheet(null); setRemoveTarget(null);
    void load();
  }, [load]);

  const title = shiftName || data?.shift.name || 'Зміна';
  const items = data?.items ?? [];
  const staff = data?.staff ?? [];

  /** Помилка зміни: тост; якщо дані застаріли — перечитати список, а якщо запису вже немає — закрити вікна. */
  const onMutErr = useCallback((e: unknown) => {
    toast.error(respErr(e));
    const code = (e as Error)?.message;
    if (!STALE_CODES.has(code)) return;
    void load(true);
    if (code === 'not_found') { setSheet(null); setRemoveTarget(null); }
  }, [load]);

  /** Закрити лише те вікно, з якого пішов запит (якщо людина вже відкрила інше — не чіпати його). */
  const finish = (started: SheetState) => {
    setSheet((s) => (s === started ? null : s));
    void load(true);
  };

  const confirmRemove = async () => {
    const item = removeTarget;
    if (!item || removing) return;
    setRemoving(true);
    try {
      const res = await respCall<{ ok: true; notified: boolean }>({ action: 'remove', id: item.id });
      toast.success('Відповідальність знято');
      if (!res.notified) warnNotNotified(item.full_name, item.has_telegram);
      setRemoveTarget((t) => (t === item ? null : t));
      await load(true);
    } catch (e) { onMutErr(e); } finally { setRemoving(false); }
  };

  if (loading && !data) {
    return <div className="flex justify-center py-10" role="status" aria-label="Завантаження відповідальностей"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>;
  }

  if (failed && !data) {
    return (
      <div className="space-y-3 py-6 text-center">
        <p className="text-sm text-muted-foreground">Не вдалося завантажити відповідальності</p>
        <Button variant="secondary" className="min-h-11" onClick={() => load()}>Спробувати ще раз</Button>
      </div>
    );
  }

  return (
    <section className="space-y-3 pt-3" aria-label="Хто за що відповідає">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-bold">Хто за що відповідає</h3>
        {items.length > 0 && <span className="text-xs text-muted-foreground">{items.length}</span>}
      </div>

      <Button className="h-12 w-full rounded-xl font-bold" onClick={() => setSheet({ mode: 'assign' })}>
        <Plus className="size-4" /> Назначити задачу
      </Button>

      {items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border px-4 py-6 text-center">
          <ClipboardList className="mx-auto mb-2 size-6 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">На цій зміні ще нікому не назначено відповідальностей</p>
        </div>
      ) : (
        <ul className="space-y-2">
          {items.map((item) => (
            <li key={item.id} className="rounded-2xl border border-border bg-card/60 p-3">
              <p className="whitespace-pre-wrap break-words text-sm">{item.text}</p>
              <div className="mt-2 flex min-w-0 items-center gap-1.5 text-xs">
                <UserRound className="size-3.5 shrink-0 text-primary" />
                <span className="truncate font-semibold">{item.full_name}</span>
                <span className="shrink-0 text-muted-foreground">· {KIND_LABEL[item.kind] ?? KIND_LABEL.supervisor}</span>
              </div>
              {!item.has_telegram && (
                <p className="mt-1 flex items-center gap-1 text-[11px] text-amber-500">
                  <AlertTriangle className="size-3 shrink-0" /> без Telegram — повідомлення не надходять
                </p>
              )}
              <div className="mt-2.5 grid grid-cols-3 gap-1.5 border-t border-border/60 pt-2.5">
                <ActionButton icon={<Pencil className="size-4" />} label="Редагувати" target={item} onClick={() => setSheet({ mode: 'edit', item })} />
                <ActionButton icon={<Repeat2 className="size-4" />} label="Переназначити" target={item} onClick={() => setSheet({ mode: 'reassign', item })} />
                <ActionButton icon={<Trash2 className="size-4" />} label="Зняти" target={item} destructive onClick={() => setRemoveTarget(item)} />
              </div>
            </li>
          ))}
        </ul>
      )}

      <AssignSheet
        open={sheet?.mode === 'assign'}
        onOpenChange={(v) => { if (!v) setSheet(null); }}
        shiftId={shiftId}
        shiftTitle={title}
        staff={staff}
        onDone={() => finish(sheet)}
        onError={onMutErr}
      />
      <EditSheet
        item={sheet?.mode === 'edit' ? sheet.item : null}
        onClose={() => setSheet(null)}
        onDone={() => finish(sheet)}
        onError={onMutErr}
      />
      <ReassignSheet
        item={sheet?.mode === 'reassign' ? sheet.item : null}
        staff={staff}
        onClose={() => setSheet(null)}
        onDone={() => finish(sheet)}
        onError={onMutErr}
      />

      <AlertDialog open={!!removeTarget} onOpenChange={(v) => { if (!v && !removing) setRemoveTarget(null); }}>
        <AlertDialogContent className="w-[calc(100vw-1rem)] max-w-sm rounded-2xl">
          <AlertDialogHeader>
            <AlertDialogTitle>Зняти відповідальність?</AlertDialogTitle>
            <AlertDialogDescription>
              {removeTarget
                ? `${removeTarget.full_name} більше не відповідатиме за це. ${removeTarget.has_telegram
                  ? 'Людина отримає повідомлення в Telegram.'
                  : 'Повідомлення не надійде — людина без Telegram.'}`
                : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-11" disabled={removing}>Скасувати</AlertDialogCancel>
            <AlertDialogAction
              className="min-h-11 bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={removing}
              onClick={(e) => { e.preventDefault(); void confirmRemove(); }}
            >
              {removing && <Loader2 className="size-4 animate-spin" />} Зняти
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

function ActionButton({ icon, label, target, onClick, destructive }: {
  icon: ReactNode; label: string; target: Item; onClick: () => void; destructive?: boolean;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      aria-label={`${label}: ${target.full_name} — ${shortText(target.text)}`}
      onClick={onClick}
      className={`h-auto min-h-11 min-w-0 flex-col gap-0.5 px-1 py-1.5 text-[11px] font-medium ${destructive ? 'text-destructive hover:text-destructive' : 'text-muted-foreground'}`}
    >
      {icon}
      <span className="block w-full truncate" aria-hidden>{label}</span>
    </Button>
  );
}

/** Поле тексту відповідальності з лічильником символів. */
function ResponsibilityTextField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const len = respTextLength(normalizeRespText(value));
  return (
    <div className="space-y-1.5">
      <Label htmlFor="resp-text" className="text-xs">За що відповідає людина</Label>
      <Textarea
        id="resp-text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        maxLength={RESP_TEXT_MAX + 50}
        rows={5}
        placeholder="Наприклад: ранкова зарядка о 8:00 і перевірка, що всі встали"
        className="min-h-32 rounded-xl text-base sm:text-sm"
      />
      <p className={`text-right text-[11px] ${len > RESP_TEXT_MAX ? 'text-destructive' : 'text-muted-foreground'}`}>{len} / {RESP_TEXT_MAX}</p>
    </div>
  );
}

/** Список людей зміни з пошуком за ПІБ; вибір однієї людини. */
function PeoplePicker({ staff, value, onChange, currentId }: {
  staff: Person[]; value: string | null; onChange: (id: string) => void; currentId?: string;
}) {
  const [q, setQ] = useState('');
  const list = useMemo(() => {
    const key = nameKey(q);
    return key ? staff.filter((p) => nameKey(p.full_name).includes(key)) : staff;
  }, [staff, q]);

  if (staff.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-border px-4 py-6 text-center">
        <p className="text-sm font-semibold">На цю зміну ще не додано супровід</p>
        <p className="mt-1 text-xs text-muted-foreground">Додайте людей у «Зміни» → «Редагувати» → «Супровід».</p>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Пошук за ПІБ"
          aria-label="Пошук за ПІБ"
          className="h-11 rounded-xl pl-9 text-base sm:text-sm"
        />
      </div>
      {list.length === 0 ? (
        <p className="py-4 text-center text-xs text-muted-foreground">Нікого не знайдено</p>
      ) : (
        <div role="radiogroup" aria-label="Людина" className="space-y-1.5">
          {list.map((p) => {
            const current = p.user_id === currentId;
            const on = p.user_id === value;
            return (
              <button
                key={p.user_id}
                type="button"
                role="radio"
                aria-checked={on}
                disabled={current}
                onClick={() => onChange(p.user_id)}
                className={`flex min-h-11 w-full items-center gap-3 rounded-xl border px-3 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${on ? 'border-primary bg-primary/10' : 'border-border bg-card/60 hover:bg-muted'}`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">{p.full_name}</span>
                  <span className="block truncate text-[11px] text-muted-foreground">
                    {KIND_LABEL[p.kind]}
                    {p.teams.length > 0 && ` · команда ${p.teams.map((t) => `№${t}`).join(', ')}`}
                    {current && ' · зараз відповідає'}
                  </span>
                  {!p.has_telegram && <span className="block text-[11px] text-amber-500">без Telegram</span>}
                </span>
                {on && <Check className="size-4 shrink-0 text-primary" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Якщо обрану людину прибрали зі зміни (список перечитано), вибір скидаємо. */
function useDropMissing(picked: string | null, setPicked: (v: string | null) => void, staff: Person[]) {
  useEffect(() => {
    if (picked && !staff.some((p) => p.user_id === picked)) setPicked(null);
  }, [picked, setPicked, staff]);
}

function AssignSheet({ open, onOpenChange, shiftId, shiftTitle, staff, onDone, onError }: {
  open: boolean; onOpenChange: (v: boolean) => void; shiftId: string; shiftTitle: string; staff: Person[];
  onDone: () => void; onError: (e: unknown) => void;
}) {
  const [step, setStep] = useState<'text' | 'people'>('text');
  const [text, setText] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { if (!open) { setStep('text'); setText(''); setPicked(null); setBusy(false); } }, [open]);
  useDropMissing(picked, setPicked, staff);

  const submit = async () => {
    if (!picked || !textOk(text) || busy) return;
    setBusy(true);
    try {
      const res = await respCall<MutateResult>({ action: 'create', shift_id: shiftId, staff_user_id: picked, text: normalizeRespText(text) });
      toast.success('Відповідальність назначено');
      if (!res.notified) warnNotNotified(res.item.full_name, res.item.has_telegram);
      onDone();
    } catch (e) { setBusy(false); onError(e); }
  };

  const footer = step === 'text' ? (
    <Button className="h-12 w-full rounded-xl font-bold" disabled={!textOk(text)} onClick={() => setStep('people')}>
      <UserRound className="size-4" /> Обрати людину
    </Button>
  ) : (
    <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-2">
      <Button variant="secondary" className="h-12 rounded-xl" disabled={busy} onClick={() => setStep('text')}>Назад</Button>
      <Button className="h-12 rounded-xl font-bold" disabled={!picked || busy} onClick={submit}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />} Назначити
      </Button>
    </div>
  );

  return (
    <FormSheet
      open={open}
      // Поки запит триває, вікно не закривається (інакше відповідь закрила б інше, вже відкрите вікно).
      onOpenChange={(v) => { if (!v && busy) return; onOpenChange(v); }}
      dirty={open && (busy || text.trim() !== '' || !!picked)}
      closeDisabled={busy}
      title={step === 'text' ? 'Назначити задачу' : 'Оберіть людину'}
      description={shiftTitle}
      footer={footer}
    >
      {step === 'text' ? (
        <ResponsibilityTextField value={text} onChange={setText} />
      ) : (
        <div className="space-y-3">
          <p className="whitespace-pre-wrap break-words rounded-xl bg-muted px-3 py-2 text-xs">{normalizeRespText(text)}</p>
          <PeoplePicker staff={staff} value={picked} onChange={setPicked} />
        </div>
      )}
    </FormSheet>
  );
}

function EditSheet({ item, onClose, onDone, onError }: {
  item: Item | null; onClose: () => void; onDone: () => void; onError: (e: unknown) => void;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { setText(item?.text ?? ''); setBusy(false); }, [item]);

  const changed = !!item && normalizeRespText(text) !== item.text;

  const submit = async () => {
    if (!item || !changed || !textOk(text) || busy) return;
    setBusy(true);
    try {
      const res = await respCall<MutateResult>({ action: 'update', id: item.id, text: normalizeRespText(text) });
      toast.success('Відповідальність змінено');
      if (!res.notified) warnNotNotified(res.item.full_name, res.item.has_telegram);
      onDone();
    } catch (e) { setBusy(false); onError(e); }
  };

  return (
    <FormSheet
      open={!!item}
      onOpenChange={(v) => { if (!v && !busy) onClose(); }}
      dirty={busy || changed}
      closeDisabled={busy}
      title="Редагувати відповідальність"
      description={item?.full_name}
      footer={(
        <Button className="h-12 w-full rounded-xl font-bold" disabled={!changed || !textOk(text) || busy} onClick={submit}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />} Зберегти
        </Button>
      )}
    >
      <ResponsibilityTextField value={text} onChange={setText} />
    </FormSheet>
  );
}

function ReassignSheet({ item, staff, onClose, onDone, onError }: {
  item: Item | null; staff: Person[]; onClose: () => void; onDone: () => void; onError: (e: unknown) => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setPicked(null); setBusy(false); }, [item]);
  useDropMissing(picked, setPicked, staff);

  const submit = async () => {
    if (!item || !picked || picked === item.staff_user_id || busy) return;
    setBusy(true);
    try {
      const res = await respCall<MutateResult>({ action: 'reassign', id: item.id, staff_user_id: picked });
      toast.success('Відповідальність переназначено');
      if (!res.notified) warnNotNotified(res.item.full_name, res.item.has_telegram);
      onDone();
    } catch (e) { setBusy(false); onError(e); }
  };

  return (
    <FormSheet
      open={!!item}
      onOpenChange={(v) => { if (!v && !busy) onClose(); }}
      dirty={busy || !!picked}
      closeDisabled={busy}
      title="Переназначити"
      description={item ? `Зараз: ${item.full_name}` : undefined}
      footer={(
        <Button className="h-12 w-full rounded-xl font-bold" disabled={!picked || picked === item?.staff_user_id || busy} onClick={submit}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Repeat2 className="size-4" />} Переназначити
        </Button>
      )}
    >
      {item && (
        <div className="space-y-3">
          <p className="whitespace-pre-wrap break-words rounded-xl bg-muted px-3 py-2 text-xs">{item.text}</p>
          <PeoplePicker staff={staff} value={picked} onChange={setPicked} currentId={item.staff_user_id} />
        </div>
      )}
    </FormSheet>
  );
}

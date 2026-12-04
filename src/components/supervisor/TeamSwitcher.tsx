import { useState } from 'react';
import { ArrowRightLeft, Check, Loader2 } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

export interface TeamSwitchOption {
  /** id призначення (staff_assignments), саме його приймає enter_shift */
  id: string;
  team: number;
  shiftName: string;
  /** Підпис команди з урахуванням спортивної зміни («6» або «6-СПОРТ») */
  label: string;
}

export interface TeamSwitchProps {
  options: TeamSwitchOption[];
  currentId: string | null;
  onSwitch: (id: string) => Promise<void> | void;
}

/** Перемикач між командами, які супровід веде одночасно (напр. коротка й довга зміна). */
const TeamSwitcher = ({ options, currentId, onSwitch, isDark }: TeamSwitchProps & { isDark: boolean }) => {
  const [switching, setSwitching] = useState(false);
  if (!options.some((o) => o.id !== currentId)) return null;

  const pick = async (id: string) => {
    if (switching || id === currentId) return;
    setSwitching(true);
    try { await onSwitch(id); } catch { /* помилку показує onSwitch */ } finally { setSwitching(false); }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Перемкнути команду"
          disabled={switching}
          className={cn(
            'min-h-[44px] min-w-[44px] shrink-0 rounded-xl border flex items-center justify-center transition-all shadow-sm active:scale-95 disabled:opacity-60',
            isDark
              ? 'bg-white/5 border-white/10 text-[#FA5A15] hover:bg-white/10'
              : 'bg-slate-100 border-slate-200 text-[#FA5A15] hover:bg-slate-200',
          )}
        >
          {switching ? <Loader2 className="w-4 h-4 animate-spin" /> : <ArrowRightLeft className="w-4 h-4" strokeWidth={2.2} />}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        sideOffset={8}
        className={cn(
          'w-72 max-w-[calc(100vw-1rem)] rounded-xl p-1 backdrop-blur-xl',
          isDark ? 'bg-[#0F1523]/95 border-white/10 text-slate-100' : 'bg-white border-slate-200 text-slate-900',
        )}
      >
        <DropdownMenuLabel className={cn('text-[10px] font-bold uppercase tracking-wider', isDark ? 'text-slate-400' : 'text-slate-500')}>
          Мої команди
        </DropdownMenuLabel>
        {options.map((o) => {
          const current = o.id === currentId;
          return (
            <DropdownMenuItem
              key={o.id}
              disabled={current}
              aria-current={current ? 'true' : undefined}
              onSelect={() => { void pick(o.id); }}
              className={cn(
                'min-h-11 gap-2 rounded-lg text-sm data-[disabled]:opacity-100',
                isDark ? 'focus:bg-white/10 focus:text-white' : 'focus:bg-slate-100',
                current && 'font-bold',
              )}
            >
              <span className="w-4 shrink-0">{current && <Check className="w-4 h-4 text-[#FA5A15]" />}</span>
              <span className="min-w-0 break-words">Команда #{o.label} · {o.shiftName}</span>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export default TeamSwitcher;

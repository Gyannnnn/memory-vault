import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

const TONES = {
  ok: 'bg-keep-soft text-keep',
  warn: 'bg-warning-soft text-warning',
  bad: 'bg-skip-soft text-skip',
  info: 'bg-info-soft text-info',
  muted: 'bg-surface-sunken text-ink-muted',
} as const;

export function Pill({ tone, children }: { tone: keyof typeof TONES; children: ReactNode }) {
  return (
    <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap', TONES[tone])}>
      {children}
    </span>
  );
}

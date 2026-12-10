import type { DrillCheck, DrillCheckId } from '@memory-vault/shared';
import { AlertTriangle, CheckCircle2, Circle, Loader2, XCircle } from 'lucide-react';
import { cn } from '@/lib/utils';

export const CHECK_NAMES: Record<DrillCheckId, string> = {
  backup: 'Database backup restores',
  catalogue: 'Catalogue is current',
  originals: 'Originals download and match',
  integrity: 'Weekly integrity check',
};

function CheckIcon({ status }: { status: DrillCheck['status'] }) {
  const common = 'mt-0.5 size-4 shrink-0';
  if (status === 'ok') return <CheckCircle2 className={cn(common, 'text-keep')} aria-label="Passed" />;
  if (status === 'warning')
    return <AlertTriangle className={cn(common, 'text-warning')} aria-label="Warning" />;
  if (status === 'failed') return <XCircle className={cn(common, 'text-skip')} aria-label="Failed" />;
  if (status === 'running')
    return <Loader2 className={cn(common, 'animate-spin text-focus')} aria-label="Running" />;
  return <Circle className={cn(common, 'text-ink-subtle')} aria-label="Waiting" />;
}

/** The drill's automatic checks, one line each: what was checked and what was found. */
export function DrillChecks({ checks, compact = false }: { checks: DrillCheck[]; compact?: boolean }) {
  return (
    <ul className={cn('grid', compact ? 'gap-2' : 'gap-3')}>
      {checks.map((check) => {
        const progress =
          check.status === 'running' &&
          typeof check.facts?.checked === 'number' &&
          typeof check.facts.of === 'number'
            ? ` (${check.facts.checked} of ${check.facts.of})`
            : '';
        return (
          <li key={check.id} className="flex items-start gap-3 text-sm">
            <CheckIcon status={check.status} />
            <div className="min-w-0">
              <p className="font-medium">
                {CHECK_NAMES[check.id]}
                {progress && <span className="font-normal text-ink-muted tabular-nums">{progress}</span>}
              </p>
              {check.detail && !compact && <p className="mt-0.5 text-ink-muted">{check.detail}</p>}
              {check.detail && compact && check.status !== 'ok' && (
                <p className="mt-0.5 text-xs text-ink-muted">{check.detail}</p>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

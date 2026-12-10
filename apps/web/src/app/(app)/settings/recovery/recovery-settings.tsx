'use client';

import type { ContinuityStatus, DrillStatus } from '@memory-vault/shared';
import { useQuery } from '@tanstack/react-query';
import { LifeBuoy } from 'lucide-react';
import Link from 'next/link';
import { ExportCard } from '@/components/export/export-card';
import { Button } from '@/components/ui/button';
import { continuityQueries } from '@/lib/continuity';
import { formatDate } from '@/lib/format';
import { LoadError, Row, Rows, RowsLoading, Section } from '../security/section';
import { DrillChecks } from './drill-checks';
import { EmergencySection } from './emergency-section';
import { KitSection } from './kit-section';
import { Pill } from './pill';

const EXPORT_TEXT =
  'Every original, byte for byte, in the folders it came from, on a drive you keep. Run it now and then: it carries on where it left off.';
const KIT_TEXT =
  'A printed page with what you’d need to get back in, or to reach your files without this app. Keep it somewhere safe.';
const EMERGENCY_TEXT =
  'Let someone you trust see and download your library if something happens to you. Off unless you add someone.';
const DRILL_TEXT =
  'Once a year, about 10 minutes: check that the backups really restore and the kit really works.';

/** Settings › Backup & recovery: exports, the kit, emergency access and the yearly drill. */
export function RecoverySettings() {
  const status = useQuery(continuityQueries.status());

  if (status.isPending)
    return (
      <>
        {[
          ['Export to a drive', EXPORT_TEXT],
          ['Emergency kit', KIT_TEXT],
          ['Emergency access', EMERGENCY_TEXT],
          ['Restore drill', DRILL_TEXT],
        ].map(([title, text]) => (
          <Section key={title} title={title!} description={text}>
            <RowsLoading count={1} />
          </Section>
        ))}
      </>
    );
  if (status.isError)
    return (
      <div className="px-4 py-8 sm:px-8">
        <LoadError message="Couldn’t load Backup & recovery." onRetry={() => void status.refetch()} />
      </div>
    );

  return (
    <>
      <Section title="Export to a drive" description={EXPORT_TEXT}>
        <ExportCard lastExport={status.data.lastExport} />
      </Section>
      <KitSection status={status.data} description={KIT_TEXT} />
      <EmergencySection status={status.data} description={EMERGENCY_TEXT} />
      <DrillSection status={status.data} />
    </>
  );
}

const DRILL_RESULT: Record<DrillStatus, { tone: 'ok' | 'warn' | 'bad' | 'info'; label: string }> = {
  passed: { tone: 'ok', label: 'Passed' },
  warnings: { tone: 'warn', label: 'Passed with warnings' },
  failed: { tone: 'bad', label: 'Failed' },
  running: { tone: 'info', label: 'Checking' },
};

function DrillSection({ status }: { status: ContinuityStatus }) {
  const { last, due, dueAt, snoozedUntil } = status.drill;
  const unfinished = last && !last.completedAt;
  const result = last ? DRILL_RESULT[last.status] : null;
  return (
    <Section
      title="Restore drill"
      description={DRILL_TEXT}
      action={
        <Button asChild variant={due ? 'default' : 'outline'}>
          <Link href="/settings/recovery/drill">
            {unfinished ? 'Carry on with the drill' : 'Start drill'}
          </Link>
        </Button>
      }
    >
      <Rows>
        <Row
          icon={<LifeBuoy className="size-4" aria-hidden="true" />}
          title={
            last?.completedAt
              ? `Last drill ${formatDate(last.completedAt)}`
              : unfinished
                ? `Started ${formatDate(last.startedAt)}, not finished`
                : 'Never done'
          }
          badge={
            due ? (
              <Pill tone="warn">Due</Pill>
            ) : result && last?.completedAt ? (
              <Pill tone={result.tone}>{result.label}</Pill>
            ) : undefined
          }
          meta={[
            due ? 'Due now · about 10 minutes' : `Next one due ${formatDate(dueAt)}`,
            snoozedUntil && new Date(snoozedUntil) > new Date()
              ? `reminder back ${formatDate(snoozedUntil)}`
              : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        />
      </Rows>
      {last?.completedAt && last.checks.length > 0 && (
        <div className="mt-4 px-1">
          <DrillChecks checks={last.checks} compact />
        </div>
      )}
    </Section>
  );
}

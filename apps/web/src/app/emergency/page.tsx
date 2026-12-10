import type { Metadata } from 'next';
import { Brand } from '@/components/brand';
import { EmergencyForm } from './emergency-form';

export const metadata: Metadata = { title: 'Emergency access' };

export default async function EmergencyPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ended = (await searchParams).ended !== undefined;
  return (
    <main className="grid min-h-dvh place-items-center px-4 py-12">
      <div className="w-full max-w-[420px]">
        <Brand className="mb-10" />
        <EmergencyForm ended={ended} />
        <p className="mt-10 text-xs leading-relaxed text-ink-subtle">
          Emergency access is view only. The vault’s owner is told when it’s asked for, can say no during the
          waiting period, and can end it at any time. Everything is logged.
        </p>
      </div>
    </main>
  );
}

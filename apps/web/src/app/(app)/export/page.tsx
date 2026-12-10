import type { Metadata } from 'next';
import { PageHeader } from '@/components/page-header';
import { ExportCard } from '@/components/export/export-card';

export const metadata: Metadata = { title: 'Export everything' };

/** Every original to a drive. Emergency access reaches it from its nav; the owner from Storage and Settings. */
export default function ExportPage() {
  return (
    <>
      <PageHeader title="Export everything" />
      <div className="max-w-2xl px-4 py-8 sm:px-8">
        <p className="mb-5 text-sm text-ink-muted">
          Every original, byte for byte, into the folders it came from, each checked against its SHA-256 as
          it’s written. If it stops, run it again into the same folder: files already there are skipped.
        </p>
        <ExportCard />
        <p className="mt-4 text-xs text-ink-muted">
          For a few files or one folder, select them in Photos, Search or Folders and download.
        </p>
      </div>
    </>
  );
}

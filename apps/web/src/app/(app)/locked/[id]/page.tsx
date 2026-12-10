import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { LockedFolderView } from '@/components/locked/folder-view';

export const metadata: Metadata = { title: 'Locked folder' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function LockedFolderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  return <LockedFolderView key={id} folderId={id} />;
}

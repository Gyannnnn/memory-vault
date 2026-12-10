import type { Metadata } from 'next';
import { LockedFoldersView } from '@/components/locked/folders-view';

export const metadata: Metadata = { title: 'Locked folders' };

export default function LockedFoldersPage() {
  return <LockedFoldersView />;
}

import type { ReactNode } from 'react';
import { LockedProvider } from '@/components/locked/locked-provider';

/** Unlocked folders' keys live here: moving between locked folders keeps them, leaving locks them all. */
export default function LockedLayout({ children }: { children: ReactNode }) {
  return <LockedProvider>{children}</LockedProvider>;
}

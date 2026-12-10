import type { Metadata } from 'next';
import { RecoverySettings } from './recovery-settings';

export const metadata: Metadata = { title: 'Backup & recovery' };

export default function RecoveryPage() {
  return <RecoverySettings />;
}

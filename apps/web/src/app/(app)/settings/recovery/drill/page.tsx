import type { Metadata } from 'next';
import { DrillFlow } from './drill-flow';

export const metadata: Metadata = { title: 'Restore drill' };

export default function DrillPage() {
  return <DrillFlow />;
}

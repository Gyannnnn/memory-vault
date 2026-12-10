import type { Metadata } from 'next';
import { KitSheets } from './kit-sheets';

export const metadata: Metadata = { title: 'Emergency kit' };

/** Outside the app's frame, so it prints as just the kit. */
export default function KitPage() {
  return <KitSheets />;
}

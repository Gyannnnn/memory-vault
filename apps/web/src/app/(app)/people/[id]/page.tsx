import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PersonView } from '@/components/people/person-view';

export const metadata: Metadata = { title: 'People' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function PersonPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  return <PersonView key={id} personId={id} />;
}

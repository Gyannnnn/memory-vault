'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useContinuityStatus } from '@/components/shell/continuity-banners';
import { cn } from '@/lib/utils';

const TABS = [
  { href: '/settings/security', label: 'Security' },
  { href: '/settings/recovery', label: 'Backup & recovery' },
  { href: '/settings/sharing', label: 'Sharing' },
  { href: '/settings/activity', label: 'Activity' },
];

/** Settings' page bar: its name, then one tab per section. */
export function SettingsHeader() {
  const pathname = usePathname();
  const attention = (useContinuityStatus().data?.attention ?? 0) > 0;
  return (
    <header className="border-b px-4 sm:px-8">
      <div className="flex h-12 items-center md:h-14">
        <h1 className="text-lg font-medium tracking-tight">Settings</h1>
      </div>
      <nav aria-label="Settings sections" className="-mb-px flex gap-6 overflow-x-auto">
        {TABS.map((tab) => {
          const active = pathname === tab.href || pathname.startsWith(`${tab.href}/`);
          const dot = attention && tab.href === '/settings/recovery';
          return (
            <Link
              key={tab.href}
              href={tab.href}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'flex h-10 shrink-0 items-center gap-1.5 border-b-2 text-sm font-medium whitespace-nowrap transition-colors duration-(--duration-fast)',
                'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus',
                active ? 'border-ink text-ink' : 'border-transparent text-ink-muted hover:text-ink',
              )}
            >
              {tab.label}
              {dot && (
                <>
                  <span className="size-1.5 rounded-full bg-skip" aria-hidden="true" />
                  <span className="sr-only">, needs attention</span>
                </>
              )}
            </Link>
          );
        })}
      </nav>
    </header>
  );
}

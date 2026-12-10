import { useId } from 'react';
import { cn } from '@/lib/utils';

/**
 * Brand colours: the mark is the one place in the app that is colourful, so they are fixed
 * here rather than in the neutral theme tokens. They read on light and dark surfaces alike.
 * `src/app/icon.svg` (the browser tab icon) draws the same mark.
 */
const colours = {
  left: '#F25C54',
  right: '#4F6BED',
  front: '#FFB020',
  sun: '#FFFFFF',
  hill: '#12A975',
  hillShade: '#0B8A5F',
} as const;

/** The Memory Vault mark: three photos fanned out, the front one a sunlit landscape. */
export function BrandMark({ className }: { className?: string }) {
  // Several marks can share a page (one of them hidden), so each needs its own ids.
  const id = useId();
  const gap = `${id}-gap`;
  const card = `${id}-card`;
  return (
    <svg viewBox="0 0 48 48" aria-hidden="true" className={cn('size-8 shrink-0', className)}>
      <defs>
        {/* A clear gap around the front photo, whatever the background. */}
        <mask id={gap}>
          <rect width="48" height="48" fill="#fff" />
          <rect x="11.5" y="4.5" width="25" height="35" rx="6.5" fill="#000" />
        </mask>
        <clipPath id={card}>
          <rect x="13" y="6" width="22" height="32" rx="5" />
        </clipPath>
      </defs>
      <g mask={`url(#${gap})`}>
        <rect x="13" y="8" width="22" height="30" rx="5" fill={colours.left} transform="rotate(-20 24 44)" />
        <rect x="13" y="8" width="22" height="30" rx="5" fill={colours.right} transform="rotate(20 24 44)" />
      </g>
      <g clipPath={`url(#${card})`}>
        <rect x="13" y="6" width="22" height="32" fill={colours.front} />
        <circle cx="28" cy="14" r="3.25" fill={colours.sun} />
        <path d="M11 40v-9.5l7.5-8 9 10 3.75-4L37 35.5V40z" fill={colours.hill} />
        <path d="m22.5 40 8.75-11.5L37 35.5V40z" fill={colours.hillShade} />
      </g>
    </svg>
  );
}

export function Brand({ className }: { className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-2.5', className)}>
      <BrandMark />
      <span className="text-md font-medium tracking-tight">Memory Vault</span>
    </span>
  );
}

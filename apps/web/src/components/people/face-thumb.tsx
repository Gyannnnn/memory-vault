/* eslint-disable @next/next/no-img-element -- presigned S3 WebP derivatives */
import type { FaceCrop } from '@memory-vault/shared';
import { UserRound } from 'lucide-react';
import { cn } from '@/lib/utils';

/** How much room around the face, as a multiple of its size. */
const MARGIN = 1.7;

/**
 * Places the preview so only the face shows in a square frame: no new image is made or
 * stored. Percentages of the frame, so it fits any size.
 */
export function faceStyle(crop: FaceCrop): React.CSSProperties {
  const { width, height } = crop;
  const [x, y, w, h] = crop.box;
  const side = Math.min(Math.max(w * width, h * height) * MARGIN, width, height);
  const left = Math.min(Math.max(x * width + (w * width) / 2 - side / 2, 0), width - side);
  const top = Math.min(Math.max(y * height + (h * height) / 2 - side / 2, 0), height - side);
  return {
    width: `${(width / side) * 100}%`,
    height: `${(height / side) * 100}%`,
    left: `${(-left / side) * 100}%`,
    top: `${(-top / side) * 100}%`,
  };
}

/**
 * A face as a circle (or a placeholder when there's no crop). Decorative: the name is next to
 * it. The preview loads only when the face comes near the screen.
 */
export function FaceThumb({
  crop,
  className,
  eager = false,
}: {
  crop: FaceCrop | null;
  className?: string;
  /** Load at once (a face that is on screen from the start). */
  eager?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'relative grid shrink-0 place-items-center overflow-hidden rounded-full bg-surface-sunken',
        'after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-ink/10 after:ring-inset',
        className,
      )}
    >
      {crop ? (
        <img
          src={crop.src}
          alt=""
          loading={eager ? 'eager' : 'lazy'}
          decoding="async"
          draggable={false}
          className="absolute max-w-none select-none"
          style={faceStyle(crop)}
        />
      ) : (
        <UserRound className="size-1/2 text-ink-subtle" strokeWidth={1.6} />
      )}
    </span>
  );
}

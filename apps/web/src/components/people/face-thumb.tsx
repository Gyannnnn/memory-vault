import type { FaceCrop } from '@memory-vault/shared';
import { UserRound } from 'lucide-react';
import { cn } from '@/lib/utils';

/** How much room around the face, as a multiple of its size. */
const MARGIN = 1.7;

/** CSS that shows just the face from the preview: no new image is made or stored. */
export function faceStyle(crop: FaceCrop): React.CSSProperties {
  const { width, height } = crop;
  const [x, y, w, h] = crop.box;
  const side = Math.min(Math.max(w * width, h * height) * MARGIN, width, height);
  const left = Math.min(Math.max(x * width + (w * width) / 2 - side / 2, 0), width - side);
  const top = Math.min(Math.max(y * height + (h * height) / 2 - side / 2, 0), height - side);
  return {
    backgroundImage: `url("${crop.src}")`,
    backgroundSize: `${(width / side) * 100}% ${(height / side) * 100}%`,
    backgroundPosition: `${width === side ? 0 : (left / (width - side)) * 100}% ${height === side ? 0 : (top / (height - side)) * 100}%`,
  };
}

/** A face as a circle (or a placeholder when there's no crop). Decorative: the name is next to it. */
export function FaceThumb({ crop, className }: { crop: FaceCrop | null; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'grid shrink-0 place-items-center overflow-hidden rounded-full bg-surface-sunken bg-no-repeat ring-1 ring-ink/10 ring-inset',
        className,
      )}
      style={crop ? faceStyle(crop) : undefined}
    >
      {!crop && <UserRound className="size-1/2 text-ink-subtle" strokeWidth={1.6} />}
    </span>
  );
}

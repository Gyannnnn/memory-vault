import { z } from 'zod';

/** A face to show cropped from a photo's 1080 px preview: [x, y, w, h] as fractions of it. */
export interface FaceCrop {
  /** The 1080 px preview (upright). */
  src: string;
  /** Pixel size of that preview, for the crop's aspect. */
  width: number;
  height: number;
  box: [number, number, number, number];
}

export interface PersonSummary {
  id: string;
  /** Null until named. */
  name: string | null;
  hidden: boolean;
  /** Photos and videos with this person in them (trashed ones left out). */
  count: number;
  cover: FaceCrop | null;
}

export interface PeopleList {
  people: PersonSummary[];
}

/** A face found in a photo, and who it is if known. */
export interface AssetFace {
  faceId: string;
  personId: string | null;
  name: string | null;
  box: [number, number, number, number];
}

export const updatePersonRequest = z
  .object({
    name: z.string().trim().min(1).max(100).nullable().optional(),
    hidden: z.boolean().optional(),
    coverFaceId: z.uuid().optional(),
  })
  .strict()
  .refine(
    (value) => value.name !== undefined || value.hidden !== undefined || value.coverFaceId !== undefined,
    'Nothing to change',
  );
export type UpdatePersonRequest = z.input<typeof updatePersonRequest>;

export const mergePeopleRequest = z.object({ into: z.uuid() }).strict();

/** "Not this person": these photos' faces stop belonging to the person, for good. */
export const removeFromPersonRequest = z.object({ assetIds: z.array(z.uuid()).min(1).max(5000) }).strict();

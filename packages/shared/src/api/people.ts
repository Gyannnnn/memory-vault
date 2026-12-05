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

/** Ready-made relationship labels; the owner can type their own too. */
export const PERSON_RELATIONSHIPS = [
  'Family',
  'Friend',
  'Classmate',
  'Colleague',
  'Relative',
  'Partner',
  'Neighbour',
  'Teacher',
] as const;
export const MAX_RELATIONSHIPS = 8;
export const MAX_RELATIONSHIP_LENGTH = 30;

export interface PersonSummary {
  id: string;
  /** Null until named. */
  name: string | null;
  hidden: boolean;
  favorite: boolean;
  /** Labels the owner gave, e.g. "Friend", "Classmate", in the order given. */
  relationships: string[];
  /** Photos and videos with this person in them (trashed ones left out). */
  count: number;
  cover: FaceCrop | null;
  /** The owner picked the cover (otherwise it's their best face, chosen automatically). */
  coverChosen: boolean;
  /** Their first and last photo (wall-clock, like `localAt`); null if none has a date. */
  span: { from: string; to: string } | null;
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

/** One of a person's faces, offered as their cover. */
export interface PersonFace {
  faceId: string;
  assetId: string;
  crop: FaceCrop;
}

export interface PersonFacesPage {
  faces: PersonFace[];
  /** All their visible faces. */
  total: number;
}

export const personFacesQuery = z.object({
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(96).default(48),
});

/** Someone who might be the same person, with how alike their faces are on average (0–1). */
export interface SimilarPerson {
  person: PersonSummary;
  similarity: number;
}

export interface SimilarPeople {
  people: SimilarPerson[];
}

const relationship = z
  .string()
  .trim()
  .min(1, 'A relationship can’t be empty')
  .max(MAX_RELATIONSHIP_LENGTH, `Keep relationships under ${MAX_RELATIONSHIP_LENGTH} characters`);

/** Trimmed, and each label once (the first spelling wins when only the case differs). */
const relationships = z
  .array(relationship)
  .max(MAX_RELATIONSHIPS, `At most ${MAX_RELATIONSHIPS} relationships`)
  .transform((labels) =>
    labels.filter(
      (label, index) => labels.findIndex((other) => other.toLowerCase() === label.toLowerCase()) === index,
    ),
  );

export const updatePersonRequest = z
  .object({
    name: z.string().trim().min(1).max(100).nullable().optional(),
    hidden: z.boolean().optional(),
    favorite: z.boolean().optional(),
    relationships: relationships.optional(),
    /** A face of theirs; null goes back to choosing automatically. */
    coverFaceId: z.uuid().nullable().optional(),
  })
  .strict()
  .refine((value) => Object.values(value).some((field) => field !== undefined), 'Nothing to change');
export type UpdatePersonRequest = z.input<typeof updatePersonRequest>;

/** The same change for several people at once. */
export const updatePeopleRequest = z
  .object({
    ids: z.array(z.uuid()).min(1).max(500),
    hidden: z.boolean().optional(),
    favorite: z.boolean().optional(),
  })
  .strict()
  .refine((value) => value.hidden !== undefined || value.favorite !== undefined, 'Nothing to change');
export type UpdatePeopleRequest = z.input<typeof updatePeopleRequest>;

export const mergePeopleRequest = z.object({ into: z.uuid() }).strict();

/** Everyone in `from` becomes `into`. */
export const mergeManyPeopleRequest = z
  .object({ from: z.array(z.uuid()).min(1).max(50), into: z.uuid() })
  .strict();
export type MergeManyPeopleRequest = z.input<typeof mergeManyPeopleRequest>;

/** "Not the same person": never suggest these two as one again. */
export const notSamePersonRequest = z.object({ other: z.uuid() }).strict();

/** "Not this person": these photos' faces stop belonging to the person, for good. */
export const removeFromPersonRequest = z.object({ assetIds: z.array(z.uuid()).min(1).max(5000) }).strict();

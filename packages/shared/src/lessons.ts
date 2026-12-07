import { z } from 'zod';

import { TimestampSchema, UuidSchema } from './common.ts';
import { ChangeTypeSchema, LessonFeedbackKindSchema, LessonStatusSchema } from './enums.ts';

/** A reviewer lesson: one general rule learned from a rejection or an edit-and-accept (D10). */
export const LessonSchema = z.object({
  id: UuidSchema,
  /** One general imperative sentence. */
  rule: z.string(),
  /** Change types the lesson applies to (C6). */
  scope: z.array(ChangeTypeSchema).min(1),
  status: LessonStatusSchema,
  reinforcedCount: z.number().int().min(0),
  /** Feedback events the lesson was learned from. */
  sources: z.array(
    z.object({
      proposalId: UuidSchema,
      kind: LessonFeedbackKindSchema,
    }),
  ),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type Lesson = z.infer<typeof LessonSchema>;

/** A lesson as applied to a proposal (shown inside the proposal; D10). */
export const AppliedLessonSchema = z.object({
  id: UuidSchema,
  rule: z.string(),
});
export type AppliedLesson = z.infer<typeof AppliedLessonSchema>;

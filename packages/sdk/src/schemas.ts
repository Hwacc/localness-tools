import { z } from 'zod/v4'
export {
  captureKeySearchSchema,
  captureMatchSchema,
  deliveryBundleSchema,
  deliveryKeyStateSchema,
  deliveryKeyStatesSchema,
  deliveryKeyConventionSchema,
  deliveryLocaleSchema,
  deliveryLocaleStateNameSchema,
  deliveryMetaSchema,
  deliveryOutdatedSchema,
  deliveryProjectsSchema,
  keyDraftConflictSchema,
  keyNameSuggestionSchema,
  keyWriteResultSchema,
  projectReleaseSchema,
  releaseMembershipResultSchema,
} from '@localness/contract'
export type {
  CaptureKeyHit,
  CaptureKeySearch,
  CaptureMatch,
  DeliveryBundle,
  DeliveryKeyConvention,
  DeliveryKeyState,
  DeliveryKeyStates,
  DeliveryLocale,
  DeliveryLocaleStateName,
  DeliveryMeta,
  DeliveryOutdated,
  DeliveryProjectRef,
  DeliveryProjects,
  KeyDraftConflict,
  KeyNameSuggestion,
  KeyWriteResult,
  ProjectRelease,
  ReleaseMembershipResult,
} from '@localness/contract'

/** The project's local-only key names and when they were frozen; null before. */
export const localOnlyStateSchema = z.object({
  adoptedAt: z.string().nullable(),
  keys: z.array(z.string()),
})
export type LocalOnlyState = z.infer<typeof localOnlyStateSchema>

export const localOnlyWriteInputSchema = z.object({
  mode: z.enum(['add', 'remove']),
  keys: z.array(z.string()).max(5000),
  adopt: z.boolean().optional(),
})
export type LocalOnlyWriteInput = z.infer<typeof localOnlyWriteInputSchema>

export const localOnlyWriteResultSchema = z.object({
  adoptedAt: z.string().nullable(),
  added: z.number(),
  removed: z.number(),
})
export type LocalOnlyWriteResult = z.infer<typeof localOnlyWriteResultSchema>

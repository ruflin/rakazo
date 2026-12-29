import * as z from "zod";

// These schemas are annotated with named types because the app contract's inferred type sits at
// the longest the compiler can write out (TS7056); a name there is shorter than a spelled-out shape.

interface DeploymentModelOption {
  id: string;
  label: string;
}
const DeploymentModelOptionsSchema: z.ZodType<DeploymentModelOption[]> = z.array(
  z.object({ id: z.string(), label: z.string() }),
);

/**
 * The model members without their own run on, as an admin sees it. Keys never come back: only
 * whether one is saved. Null `provider` means the environment's model applies.
 */
export interface DeploymentModelSettings {
  provider: string | null;
  modelId: string | null;
  baseUrl?: string;
  keySaved: boolean;
  /** Providers an admin can connect with a key, and their models; empty where none can be. */
  providers: {
    id: string;
    name: string;
    customEndpoint?: boolean;
    models: DeploymentModelOption[];
  }[];
}
export const DeploymentModelSettingsSchema: z.ZodType<DeploymentModelSettings> = z.object({
  provider: z.string().nullable(),
  modelId: z.string().nullable(),
  baseUrl: z.string().optional(),
  keySaved: z.boolean(),
  providers: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      customEndpoint: z.boolean().optional(),
      models: DeploymentModelOptionsSchema,
    }),
  ),
});

const DeploymentProviderIdSchema = z.string().trim().min(1).max(64);
const DeploymentApiKeySchema = z.string().trim().min(1).max(4096);

/** What a provider offers the typed key, or the saved one when it is left out. */
export interface DeploymentModelListInput {
  provider: string;
  apiKey?: string;
}
export const DeploymentModelListInputSchema: z.ZodType<
  DeploymentModelListInput,
  DeploymentModelListInput
> = z.object({
  provider: DeploymentProviderIdSchema,
  apiKey: DeploymentApiKeySchema.optional(),
});
export interface DeploymentModelList {
  models: DeploymentModelOption[];
}
export const DeploymentModelListSchema: z.ZodType<DeploymentModelList> = z.object({
  models: DeploymentModelOptionsSchema,
});

/** A null provider goes back to the environment's model and removes the saved key. */
export const DeploymentModelUpdateSchema = z.union([
  z.object({ provider: z.null() }),
  z.object({
    provider: DeploymentProviderIdSchema,
    modelId: z.string().trim().min(1).max(256),
    baseUrl: z.string().trim().min(1).max(2048).optional(),
    /** Left out to keep the saved key, which requires the same provider and endpoint. */
    apiKey: DeploymentApiKeySchema.optional(),
  }),
]);
export type DeploymentModelUpdate = z.infer<typeof DeploymentModelUpdateSchema>;

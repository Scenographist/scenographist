import { z } from "zod";

/**
 * What a person agreed to before paid work: the price they saw, and an id for
 * this one press. The id is new per action and repeated on a retry of it, so a
 * second press or a lost reply never starts or charges the work twice.
 */
export const confirmationSchema = z
  .object({ credits: z.number().int().positive(), operationId: z.string().regex(/^[A-Za-z0-9_-]{16,100}$/) })
  .strict();
export type Confirmation = z.infer<typeof confirmationSchema>;

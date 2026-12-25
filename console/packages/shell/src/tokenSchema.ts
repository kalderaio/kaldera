import { z } from "zod";

/** IAM's answer to a token exchange. */
export const tokenGrantSchema = z.object({
  token: z.string().min(1),
  expires_at: z.string(),
});

import { tokenGrantSchema } from "./tokenSchema";
import { ApiError, apiFetch } from "@openkaldera/sdk";
import type { TokenProvider } from "@openkaldera/app-sdk";

/** IAM refused the exchange: the person may not open the app, or the app is disabled. */
export class AppTokenRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AppTokenRefused";
  }
}

/**
 * Exchanges the user's token at IAM for a short-lived token naming the app, which speaks for the person; IAM audits
 * it and every service checks it. The user's own token never reaches the app, not even as a fallback after a 403.
 */
export const iamTokenExchange: TokenProvider = async ({ appId }) => {
  try {
    const res = await apiFetch("/api/iam/v1/tokens:exchange", tokenGrantSchema, {
      method: "POST",
      body: JSON.stringify({ audience: appId, ttl_seconds: 900 }),
    });
    return { token: res.token, expiresAt: res.expires_at };
  } catch (err) {
    if (err instanceof ApiError && err.status === 403) {
      throw new AppTokenRefused(`forbidden: ${err.message}`);
    }
    if (err instanceof ApiError && (err.status === 404 || err.status === 405)) {
      throw new Error("token exchange is not available on this platform");
    }
    throw err;
  }
};

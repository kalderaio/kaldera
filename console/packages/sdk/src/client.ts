import { QueryCache, QueryClient } from "@tanstack/react-query";
import { ApiError } from "./api";
import { announceSessionExpired } from "./session";

/**
 * The query client every console host uses. A refused token (401) ends the session everywhere. Other errors
 * are shown where they happen. Client errors (4xx) are not retried, because retrying will not help.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    queryCache: new QueryCache({
      onError: (error) => {
        if (error instanceof ApiError && error.status === 401) announceSessionExpired();
      },
    }),
    defaultOptions: {
      queries: {
        staleTime: 2_000,
        retry: (count, error) => {
          if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
          return count < 2;
        },
        refetchOnWindowFocus: true,
      },
    },
  });
}

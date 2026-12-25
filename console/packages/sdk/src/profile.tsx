/**
 * The signed-in person's profile: display name and picture, and an Avatar for anyone in the console.
 * Pictures are served to signed-in people only, so they are fetched with the session's token and shown from memory.
 */
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { UserRound } from "lucide-react";
import { z } from "zod";
import { apiFetch, ApiError, getToken } from "./api";
import { initialsOf } from "./initials";

const IAM = "/api/iam";

/** An object URL for a person's picture; null while loading, without one, or when it cannot be read. */
export function useAvatarUrl(email: string | undefined, version: number | null | undefined) {
  const q = useQuery({
    queryKey: ["iam", "avatar", email, version],
    enabled: Boolean(email && version),
    staleTime: Infinity,
    gcTime: 10 * 60_000,
    queryFn: async () => {
      const res = await fetch(`${IAM}/v1/users/${encodeURIComponent(email!)}/avatar`, { headers: { Authorization: `Bearer ${getToken() ?? ""}` } });
      if (!res.ok) return null;
      return URL.createObjectURL(await res.blob());
    },
  });
  return q.data ?? null;
}

/** IAM answers for this many people at a time. */
const VERSIONS_PER_REQUEST = 100;
const versionsSchema = z.object({ versions: z.record(z.string(), z.number()) });
type Versions = ReadonlyMap<string, number>;
const joinVersions = (results: { data?: z.infer<typeof versionsSchema> }[]): Versions => new Map(results.flatMap((r) => Object.entries(r.data?.versions ?? {})));

/** The picture version of each of these people who has one, for useAvatarUrl; empty while loading or when IAM does not answer. */
export function useAvatarVersions(emails: string[]): Versions {
  const people = [...new Set(emails.map((e) => e.toLowerCase()))].filter((e) => e.includes("@")).sort();
  const batches = Array.from({ length: Math.ceil(people.length / VERSIONS_PER_REQUEST) }, (_, i) => people.slice(i * VERSIONS_PER_REQUEST, (i + 1) * VERSIONS_PER_REQUEST));
  return useQueries({
    queries: batches.map((batch) => ({
      queryKey: ["iam", "avatars", batch],
      staleTime: 5 * 60_000,
      retry: false,
      queryFn: () => apiFetch(`${IAM}/v1/avatars?${new URLSearchParams(batch.map((e) => ["email", e]))}`, versionsSchema),
    })),
    combine: joinVersions,
  });
}

/** A person as a round picture, or their initials when they have none. Decorative: say who it is next to it. */
export function Avatar({ email, version, size = 28, className = "" }: { email?: string; version?: number | null; size?: number; className?: string }) {
  const url = useAvatarUrl(email, version);
  const style = { width: size, height: size, fontSize: Math.max(12, Math.round(size * 0.4)) };
  if (url) return <img src={url} alt="" aria-hidden style={style} className={`shrink-0 rounded-full object-cover ${className}`} />;
  return (
    <span aria-hidden style={style} className={`flex shrink-0 items-center justify-center rounded-full bg-accent font-semibold text-white ${className}`}>
      {email ? initialsOf(email) : <UserRound className="size-1/2" />}
    </span>
  );
}

function useProfileWrite<T>(fn: (input: T) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["iam", "me"] });
      qc.invalidateQueries({ queryKey: ["iam", "users"] });
      qc.invalidateQueries({ queryKey: ["iam", "avatars"] });
    },
  });
}

/** Sets your own picture: JPEG or PNG; IAM crops, scales and re-encodes it. */
export function useSetMyAvatar() {
  return useProfileWrite(async (file: File) => {
    const res = await fetch(`${IAM}/v1/me/avatar`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${getToken() ?? ""}`, "Content-Type": file.type || "application/octet-stream" },
      body: file,
    });
    if (!res.ok) {
      const body = await res.text();
      let message = body;
      try {
        message = (JSON.parse(body) as { error?: string }).error ?? body;
      } catch {
        // plain text
      }
      throw new ApiError(res.status, message);
    }
  });
}

export function useRemoveMyAvatar() {
  return useProfileWrite(() => apiFetch(`${IAM}/v1/me/avatar`, z.unknown(), { method: "DELETE" }));
}

export function useRenameMe() {
  return useProfileWrite((display_name: string) => apiFetch(`${IAM}/v1/me`, z.unknown(), { method: "PATCH", body: JSON.stringify({ display_name }) }));
}

/** Which console apps a person may open, as IAM reports them. Apps are a convenience: services check every request. */

/** Apps everyone may open, whatever they were granted. */
export const ALWAYS_ALLOWED_APPS: readonly string[] = ["help"];

/** Pages everyone may open inside apps they were not granted: their own profile, and signing in. */
export const ALWAYS_ALLOWED_PATHS: readonly string[] = ["/access/profile", "/sign-in"];

/** The apps a person may open by id; "*" means every app, and an empty list only those always allowed. */
export type AppGrant = { apps: readonly string[] };

export function allAppsGranted(grant: AppGrant | null | undefined): boolean {
  if (!grant) return true;
  return grant.apps.includes("*");
}

/** A grant not known yet (IAM has not answered, or cannot) allows the app; the services still decide. */
export function appGranted(id: string, grant: AppGrant | null | undefined): boolean {
  return allAppsGranted(grant) || ALWAYS_ALLOWED_APPS.includes(id) || !!grant?.apps.includes(id);
}

export function pathAlwaysAllowed(pathname: string): boolean {
  return ALWAYS_ALLOWED_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

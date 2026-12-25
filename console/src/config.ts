import type { Project, Region } from "@openkaldera/app-sdk";
import type { ConsoleSupport } from "@openkaldera/shell";

const env = import.meta.env as Record<string, string | undefined>;

/**
 * The installation this console belongs to, set at build time: VITE_REGION_ID, VITE_REGION_NAME.
 * Apps receive it in their context; the console does not show or switch it. The observatory's own name
 * and contacts are platform settings, kept by IAM.
 */
export const REGION: Region = { id: env.VITE_REGION_ID || "local", name: env.VITE_REGION_NAME || "Local" };

/** Projects are hidden until they scope what the services return; apps receive this one. */
export const SHOW_PROJECTS = false;
export const PROJECTS: Project[] = [{ id: env.VITE_PROJECT_ID || "default", name: env.VITE_PROJECT_NAME || "Default" }];

/**
 * Who answers questions about this installation, shown in the help centre's About section. Set at build time
 * (VITE_SUPPORT_NAME, VITE_SUPPORT_EMAIL, VITE_SUPPORT_URL); without them the help centre says to ask the
 * observatory's platform administrator.
 */
export const SUPPORT: ConsoleSupport | undefined =
  env.VITE_SUPPORT_NAME || env.VITE_SUPPORT_EMAIL || env.VITE_SUPPORT_URL
    ? { name: env.VITE_SUPPORT_NAME, email: env.VITE_SUPPORT_EMAIL, url: env.VITE_SUPPORT_URL }
    : undefined;

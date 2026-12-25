import { APP_CATEGORIES, APP_ID_PATTERN, CATEGORY_IDS, appDescription, appName, categoryLabel, type AppCategory, type AppDefinition, type AppManifest, type AppSummary } from "@openkaldera/app-sdk";
import { format } from "@openkaldera/i18n";
import { shellMessages } from "./messages";

/** An app the shell can mount: compiled in (builtin) or installed at runtime (external, sandboxed iframe). */
export type RegisteredApp =
  | { kind: "builtin"; summary: AppSummary; def: AppDefinition }
  | { kind: "external"; summary: AppSummary; manifest: AppManifest };

/** Paths the shell keeps for itself. No app may use them. */
const RESERVED = new Set(["", "sign-in", "ext", "home", "api", "assets-static", "dev-apps", "inbox"]);
const SEGMENT = /^[a-z][a-z0-9-]{1,39}$/;

export class RegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RegistryError";
  }
}

function builtinSummary(def: AppDefinition): AppSummary {
  return {
    id: def.id,
    name: appName(def),
    description: appDescription(def),
    category: def.category,
    layer: def.layer,
    version: def.version,
    basePath: def.basePath ?? `/${def.id}`,
    kind: "builtin",
    permissions: def.permissions ?? [],
    keywords: def.keywords ?? [],
    icon: def.icon,
  };
}

function externalSummary(m: AppManifest): AppSummary {
  return {
    id: m.id,
    name: m.name,
    description: m.description,
    category: m.category,
    layer: m.layer ?? m.category,
    version: m.version,
    basePath: `/ext/${m.id}`,
    kind: "external",
    permissions: m.permissions,
    keywords: m.keywords,
    publisher: m.publisher,
  };
}

/**
 * The set of apps the console can show. Built-in apps are checked strictly: a mistake there is a bug in the
 * console build, so it throws. External apps are checked leniently: a bad or conflicting installed app is
 * skipped and reported, so one broken install never takes the console down.
 */
export class AppRegistry {
  readonly apps: RegisteredApp[];
  readonly problems: string[];

  constructor(builtins: AppDefinition[], externals: AppManifest[] = []) {
    const apps: RegisteredApp[] = [];
    const ids = new Set<string>();
    const paths = new Set<string>();
    for (const def of builtins) {
      const s = builtinSummary(def);
      if (!APP_ID_PATTERN.test(s.id)) throw new RegistryError(`app id "${s.id}" is not valid`);
      if (ids.has(s.id)) throw new RegistryError(`app id "${s.id}" is registered twice`);
      if (!CATEGORY_IDS.includes(s.category) || !CATEGORY_IDS.includes(s.layer)) throw new RegistryError(`app "${s.id}" has an unknown category or layer`);
      const seg = s.basePath.slice(1);
      if (!s.basePath.startsWith("/") || !SEGMENT.test(seg) || RESERVED.has(seg)) throw new RegistryError(`app "${s.id}" base path "${s.basePath}" is not allowed`);
      if (paths.has(s.basePath)) throw new RegistryError(`base path "${s.basePath}" is used twice`);
      if (def.routes.length === 0) throw new RegistryError(`app "${s.id}" has no routes`);
      for (const k of ["appName", "appDescription"] as const) {
        if (!def.messages.en[k] || !def.messages.id[k]) throw new RegistryError(`app "${s.id}" has no ${k} in both languages`);
      }
      ids.add(s.id);
      paths.add(s.basePath);
      apps.push({ kind: "builtin", summary: s, def });
    }
    const problems: string[] = [];
    for (const m of externals) {
      if (ids.has(m.id)) {
        problems.push(format(shellMessages, "skippedApp", { id: m.id }));
        continue;
      }
      ids.add(m.id);
      apps.push({ kind: "external", summary: externalSummary(m), manifest: m });
    }
    this.apps = apps;
    this.problems = problems;
  }

  /** The same registry with only the apps that pass (the ones a person may open). */
  only(keep: (a: AppSummary) => boolean): AppRegistry {
    const view = Object.create(AppRegistry.prototype) as AppRegistry;
    Object.assign(view, { apps: this.apps.filter((a) => keep(a.summary)), problems: this.problems });
    return view;
  }

  find(id: string): RegisteredApp | undefined {
    return this.apps.find((a) => a.summary.id === id);
  }

  /** The app that owns a URL path: the longest base path that is the path or a prefix of it. */
  findByPath(pathname: string): RegisteredApp | undefined {
    let best: RegisteredApp | undefined;
    for (const a of this.apps) {
      const b = a.summary.basePath;
      if ((pathname === b || pathname.startsWith(`${b}/`)) && (!best || b.length > best.summary.basePath.length)) best = a;
    }
    return best;
  }

  /** Apps grouped by category, in layer order. Empty categories are left out. */
  byCategory(): { category: AppCategory; label: string; apps: AppSummary[] }[] {
    return APP_CATEGORIES.map((c) => ({
      category: c.id,
      label: categoryLabel(c.id),
      apps: this.apps.map((a) => a.summary).filter((s) => s.category === c.id).sort((x, y) => x.name.localeCompare(y.name)),
    })).filter((g) => g.apps.length > 0);
  }

  summaries(): AppSummary[] {
    return this.apps.map((a) => a.summary);
  }
}

import { appManifestSchema, type AppManifest } from "@openkaldera/app-sdk";
import { z } from "zod";

/**
 * Where installed third-party app manifests are kept. The browser implementation is for development and
 * single-operator use; a shared, audited catalog service would implement the same interface.
 */
export interface InstalledAppStore {
  list(): Promise<AppManifest[]>;
  install(manifest: AppManifest): Promise<void>;
  uninstall(id: string): Promise<void>;
}

const storedSchema = z.array(appManifestSchema.extend({ manifestUrl: z.string() }));

export class LocalStorageAppStore implements InstalledAppStore {
  constructor(private readonly key = "kal.installed-apps") {}

  async list(): Promise<AppManifest[]> {
    try {
      const parsed = storedSchema.safeParse(JSON.parse(localStorage.getItem(this.key) ?? "[]"));
      // Stored data is re-validated on every read: a manifest edited by hand or by an older console is dropped.
      return parsed.success ? parsed.data : [];
    } catch {
      return [];
    }
  }

  async install(manifest: AppManifest): Promise<void> {
    const all = (await this.list()).filter((m) => m.id !== manifest.id);
    localStorage.setItem(this.key, JSON.stringify([...all, manifest]));
  }

  async uninstall(id: string): Promise<void> {
    const all = (await this.list()).filter((m) => m.id !== id);
    localStorage.setItem(this.key, JSON.stringify(all));
  }
}

/** In-memory store for tests and previews. */
export class MemoryAppStore implements InstalledAppStore {
  private items: AppManifest[] = [];
  async list() {
    return [...this.items];
  }
  async install(m: AppManifest) {
    this.items = [...this.items.filter((x) => x.id !== m.id), m];
  }
  async uninstall(id: string) {
    this.items = this.items.filter((x) => x.id !== id);
  }
}

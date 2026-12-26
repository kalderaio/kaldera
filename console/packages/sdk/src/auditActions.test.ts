import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "@openkaldera/i18n";
import { auditActionLabel, auditActionOptions, auditName } from "./auditActions";
import { auditActionMessages } from "./auditMessages";

const read = (p: string) => JSON.parse(readFileSync(resolve(__dirname, "../../../../platform/internal", p), "utf8"));
const actions: string[] = [
  "other.change",
  ...(read("iam/audit_actions.json") as string[]),
  ...Object.values(read("audittrail/actions_gen.json") as Record<string, { action?: string }>).flatMap((r) => r.action ?? []),
];

afterEach(() => setLocale("en"));

describe("audit actions", () => {
  it("has a name for every action a service records, and for every resource", () => {
    expect(actions.length).toBeGreaterThan(300);
    expect(actions.filter((a) => !auditActionLabel(a))).toEqual([]);
    expect([...new Set(actions.map((a) => a.split(".")[0]))].filter((r) => !(`on_${r}` in auditActionMessages.en))).toEqual([]);
  });

  it("names them in the reader's language", () => {
    expect([auditActionLabel("catalogue.archive"), auditActionLabel("session.created")]).toEqual(["Archive catalogue", "Signed in"]);
    setLocale("id");
    expect([auditActionLabel("catalogue.archive"), auditActionLabel("session.created")]).toEqual(["Arsipkan katalog", "Masuk"]);
  });

  it("shortens full names", () => {
    expect(["//iam.openkaldera.org/users/ana@x.test", "//registry.openkaldera.org/volcanoes/v1", "/v1/rules/r1", "anonymous"].map(auditName)).toEqual([
      "ana@x.test", "volcanoes/v1", "/v1/rules/r1", "anonymous",
    ]);
  });

  it("offers a whole resource only where it has several actions", () => {
    expect(auditActionOptions(["session.failed", "user.create", "session.created", "new_thing.do"], "Any").map((o) => o.value)).toEqual([
      "", "new_thing.do", "session.*", "session.created", "session.failed", "user.create",
    ]);
  });
});

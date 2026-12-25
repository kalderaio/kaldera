import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { AuditTable } from "./AuditTable";

describe("the audit table", () => {
  it("names the service that acted for a person, only when one did", () => {
    render(
      <AuditTable
        events={[
          { at: "2026-12-01T00:00:00Z", actor: "ana@example.org", via: "service:assistant", action: "token.create", target: "t1", detail: "" },
          { at: "2026-12-01T01:00:00Z", actor: "budi@example.org", action: "user.update", target: "u1", detail: "" },
        ]}
      />,
    );
    const rows = screen.getAllByRole("row");
    expect(rows[1].textContent).toContain("ana@example.orgvia service:assistant");
    expect(rows[2].textContent).not.toContain("via");
    expect(screen.getAllByText(/^via /)).toHaveLength(1);
  });
});

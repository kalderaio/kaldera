import { describe, expect, it } from "vitest";
import { initialsOf } from "./initials";

describe("avatar initials", () => {
  it("takes the first letters of a name's words, or its first two letters", () => {
    expect(initialsOf("ina.rahayu@observatory.example")).toBe("IR");
    expect(initialsOf("siti_nur-aini@x.id")).toBe("SN");
    expect(initialsOf("admin@kaldera.local")).toBe("AD");
    expect(initialsOf("station:ST01")).toBe("ST");
    expect(initialsOf("")).toBe("?");
  });
});

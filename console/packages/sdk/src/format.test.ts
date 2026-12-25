import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "@openkaldera/i18n";
import { channelHealth, formatBytes, formatRelative, parseTime, validateSampleInterval } from "./format";
import { stationRowSchema, statusResponseSchema } from "./schemas";

describe("parseTime", () => {
  it("treats Go's zero time as never", () => {
    expect(parseTime("0001-01-01T00:00:00Z")).toBeNull();
  });
  it("parses a real timestamp", () => {
    expect(parseTime("2026-10-16T10:00:00Z")?.toISOString()).toBe("2026-10-16T10:00:00.000Z");
  });
  it("rejects garbage without throwing", () => {
    expect(parseTime("not a time")).toBeNull();
  });
});

describe("formatRelative", () => {
  const now = Date.parse("2026-10-16T10:00:00Z");
  it("says never for the zero time", () => {
    expect(formatRelative("0001-01-01T00:00:00Z", now)).toBe("never");
  });
  afterEach(() => setLocale("en"));
  it("buckets seconds, minutes, hours and days in the current locale", () => {
    setLocale("en");
    expect(formatRelative("2026-10-16T09:59:58Z", now)).toBe("just now");
    expect(formatRelative("2026-10-16T09:59:30Z", now)).toBe("30 seconds ago");
    expect(formatRelative("2026-10-16T09:55:00Z", now)).toBe("5 minutes ago");
    expect(formatRelative("2026-10-16T07:00:00Z", now)).toBe("3 hours ago");
    expect(formatRelative("2026-10-14T10:00:00Z", now)).toBe("2 days ago");
    setLocale("id");
    expect(formatRelative("2026-10-16T09:59:58Z", now)).toBe("baru saja");
    expect(formatRelative("2026-10-16T09:55:00Z", now)).toBe("5 menit yang lalu");
    expect(formatRelative("0001-01-01T00:00:00Z", now)).toBe("tidak pernah");
  });
});

describe("formatBytes", () => {
  it("scales SI units and keeps small values exact, with the locale's decimal separator", () => {
    setLocale("en");
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1500)).toBe("1.5 kB");
    expect(formatBytes(56_000_000)).toBe("56 MB");
    setLocale("id");
    expect(formatBytes(1500)).toBe("1,5 kB");
    setLocale("en");
  });
});

describe("validateSampleInterval", () => {
  it("matches the device service bounds", () => {
    expect(validateSampleInterval(10)).toBeNull();
    expect(validateSampleInterval(3_600_000)).toBeNull();
    expect(validateSampleInterval(9)).not.toBeNull();
    expect(validateSampleInterval(3_600_001)).not.toBeNull();
    expect(validateSampleInterval(100.5)).not.toBeNull();
  });
});

describe("channelHealth", () => {
  it("is complete only when nothing is missing", () => {
    expect(channelHealth(0, 500)).toBe("healthy");
    expect(channelHealth(3, 500)).toBe("gaps");
    expect(channelHealth(0, 0)).toBe("empty");
  });
});

describe("response schemas", () => {
  it("fills missing lists with empty arrays instead of failing", () => {
    const row = stationRowSchema.parse({
      station_id: "ST01",
      status: "never_seen",
      last_seen: "0001-01-01T00:00:00Z",
      pending_bytes: 0,
      desired_version: 0,
      sample_interval_ms: 1000,
      channels: null,
    });
    expect(row.channels).toEqual([]);
    expect(row.agent_version).toBe("");
  });
  it("rejects an unknown status", () => {
    const r = statusResponseSchema.safeParse({
      checked_at: "2026-10-16T10:00:00Z",
      stations: [{ station_id: "ST01", status: "exploded", last_seen: "", pending_bytes: 0, desired_version: 0, sample_interval_ms: 1 }],
    });
    expect(r.success).toBe(false);
  });
});

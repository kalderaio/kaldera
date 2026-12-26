import { useCallback } from "react";
import { usePlatformPermissions } from "@openkaldera/sdk";
import { SOURCES } from "./api/sources";

const CONTEXT = ["events.assessments.read", "events.eruptions.read", "obslog.log.read", "planner.maintenance.list"];
const BOARDS = ["obslog.boards.read", "obslog.boards.write", "obslog.boards.manage"];
const ALL = [...new Set([...BOARDS, ...CONTEXT, ...SOURCES.map((s) => s.permission)])];

export function usePerms() {
  const p = usePlatformPermissions(ALL);
  const key = ALL.map((x) => Number(p.can(x))).join("");
  const can = useCallback((permission: string) => key[ALL.indexOf(permission)] === "1", [key]);
  return { can, reason: p.reason, pending: p.pending };
}

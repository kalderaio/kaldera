import { Building2, Cable, Cloud, Cpu, House, RadioTower, Router, Server, Zap, type LucideIcon } from "lucide-react";
import type { NodeKind } from "../api/schemas";

export const KIND_ICON: Record<NodeKind, LucideIcon> = {
  station: RadioTower,
  post: House,
  office: Building2,
  repeater: Router,
  link: Cable,
  gateway: Server,
  power: Zap,
  host: Cpu,
  platform: Cloud,
};

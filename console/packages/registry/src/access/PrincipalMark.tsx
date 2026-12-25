import { Bot, Cpu, Globe, UsersRound } from "lucide-react";
import { Avatar } from "@openkaldera/sdk";
import { principalId, principalKind } from "./model";

export function PrincipalMark({ principal, size = 24 }: { principal: string; size?: number }) {
  const kind = principalKind(principal);
  if (kind === "user") return <Avatar email={principalId(principal)} size={size} />;
  const Icon = kind === "group" ? UsersRound : kind === "everyone" ? Globe : kind === "service" ? Bot : Cpu;
  return (
    <span aria-hidden style={{ width: size, height: size }} className="flex shrink-0 items-center justify-center rounded-full bg-surface-2 text-fg-muted">
      <Icon className="size-3.5" />
    </span>
  );
}

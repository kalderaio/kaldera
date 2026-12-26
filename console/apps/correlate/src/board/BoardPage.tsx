import { useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router";
import { EmptyState, ErrorState, Loading } from "@openkaldera/ui";
import { useChosenVolcano, useRecordVolcano, useVolcanoList, VolcanoMissing } from "@openkaldera/registry";
import { useBoard, useBoards, type Board } from "../api/boards";
import { useTargets, useZone } from "../api/data";
import { emptySpec, type Spec } from "../model/spec";
import { BUILT_IN } from "../model/templates";
import { usePerms } from "../perms";
import { useCT } from "../text";
import { BoardEditor } from "./BoardEditor";
import { useStart, type Start } from "./start";

const Wait = () => {
  const t = useCT();
  return <div className="p-4"><Loading label={t("loading")} /></div>;
};

/** A new composition, empty or from a template. Another volcano in the top bar takes the composition along. */
export function NewBoardPage() {
  const t = useCT();
  const [params] = useSearchParams();
  const asked = params.get("template") ?? "";
  const { volcanoes, pending } = useVolcanoList();
  const { volcano, missing } = useChosenVolcano(volcanoes);
  const builtIn = BUILT_IN.find((x) => x.id === asked);
  const saved = useBoards(asked && !builtIn ? (volcano?.id ?? "") : "");
  const own = saved.data?.find((b) => b.id === asked && b.kind === "template");
  const kept = useRef<Spec | null>(null);
  if (pending || (asked && !builtIn && saved.isLoading)) return <Wait />;
  if (missing) return <div className="p-4"><VolcanoMissing volcano={missing} app={t("appName")} headingLevel={1} /></div>;
  if (!volcano) return <NoVolcano />;
  if (saved.isError) return <div className="p-4"><ErrorState error={saved.error} onRetry={() => saved.refetch()} /></div>;
  return (
    <FromTemplate
      key={`${volcano.id} ${asked}`} volcano={volcano} kept={kept}
      template={{ spec: builtIn?.spec ?? own?.spec ?? emptySpec(), title: builtIn ? t(builtIn.title) : (own?.title ?? ""), board: null }}
    />
  );
}

export function BoardPage() {
  const { id } = useParams();
  const q = useBoard(id);
  const { volcanoes, pending } = useVolcanoList();
  const chosen = useChosenVolcano(volcanoes);
  const board = q.data;
  useRecordVolcano(board?.volcano || null);
  if (q.isError) return <div className="p-4"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>;
  if (!board || pending) return <Wait />;
  const volcano = board.volcano ? { id: board.volcano, name: volcanoes?.find((v) => v.id === board.volcano)?.name ?? board.volcano } : chosen.volcano;
  if (!volcano) return <NoVolcano />;
  if (board.kind === "template") return <FromTemplate key={`${board.id} ${volcano.id}`} volcano={volcano} template={{ spec: board.spec, title: board.title, board }} />;
  return <Ready key={board.id} volcano={volcano} start={{ spec: board.spec, missing: [] }} title={board.title} board={board} />;
}

function NoVolcano() {
  const t = useCT();
  return <div className="p-4"><EmptyState title={t("noVolcanoTitle")} description={t("noVolcanoBody")} headingLevel={1} /></div>;
}

type Volcano = { id: string; name: string };

function FromTemplate({ volcano, template, kept }: { volcano: Volcano; template: { spec: Spec; title: string; board: Board | null }; kept?: React.RefObject<Spec | null> }) {
  const perms = usePerms();
  const targets = useTargets(volcano.id, perms.can);
  const [from] = useState(() => kept?.current ?? template.spec);
  const made = useStart(perms.pending ? null : from, targets, perms.can);
  // The first answer starts the board; later ones must not start it over.
  const first = useRef<Start | null>(null);
  first.current ??= made;
  if (!first.current) return <Wait />;
  return <Ready volcano={volcano} start={first.current} title={template.title} board={template.board} onSpec={kept && ((s) => (kept.current = s))} />;
}

function Ready(props: { volcano: Volcano; start: Start; title: string; board: Board | null; onSpec?: (s: Spec) => void }) {
  const zone = useZone(props.volcano.id);
  if (zone.pending) return <Wait />;
  return <BoardEditor {...props} zone={zone.zone} />;
}

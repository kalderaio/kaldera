/**
 * Settings: the observation posts drawn on a plan around the summit, the shift pattern as a 24-hour ring, and where
 * signed reports are published through Broadcast.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileText, Pencil, Plus } from "lucide-react";
import { Link } from "react-router";
import { z } from "zod";
import { useNotify } from "@openkaldera/app-sdk";
import { apiFetch } from "@openkaldera/sdk";
import { Badge, Button, buttonClass, Card, CardHeader, Checkbox, ConfirmDialog, Dialog, EmptyState, ErrorState, FormField, IconButton, Input, Loading, PageHeader, Select, Textarea } from "@openkaldera/ui";
import { useDeletePost, usePosts, useSavePost, useSaveSettings, useSettings, useTemplate, type PostInput } from "../api/hooks";
import type { Post, Settings } from "../api/schemas";
import { op } from "../shared/paths";
import { usePerms } from "../shared/perms";
import { useVolcano } from "../shared/volcano";
import { fmt, useOT } from "../text";
import { bearingName } from "../visual/geometry";

const groupSchema = z.object({ id: z.string(), display_name: z.string(), member_count: z.number().nullish().transform((v) => v ?? 0) });

function useGroups(enabled: boolean) {
  return useQuery({
    queryKey: ["broadcast", "groups", "obslog"],
    queryFn: async () => (await apiFetch("/api/broadcast/v1/groups", z.object({ groups: z.array(groupSchema).nullish().transform((v) => v ?? []) }))).groups,
    enabled,
    retry: false,
  });
}

export function SettingsPage() {
  const t = useOT();
  const perms = usePerms();
  const { query, volcano } = useVolcano();
  const canEdit = perms.can("obslog.posts.update");
  const settings = useSettings();
  const posts = usePosts(volcano?.id ?? "");
  const [editing, setEditing] = useState<Post | "new" | null>(null);

  if (query.isPending || settings.isPending) return <Loading label={t("loading")} />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  if (settings.isError) return <ErrorState error={settings.error} onRetry={() => settings.refetch()} />;

  return (
    <>
      <PageHeader title={t("settingsTitle")} description={t("settingsDescription")} />
      <div className="flex flex-col gap-4">
        <Card>
          <CardHeader
            title={t("postsTitle")}
            description={volcano ? t("postsDescription", { volcano: volcano.display_name }) : undefined}
            actions={
              canEdit && volcano && (
                <Button onClick={() => setEditing("new")}>
                  <Plus aria-hidden className="size-4" />
                  {t("addPost")}
                </Button>
              )
            }
          />
          <div className="p-4">
            {posts.isError ? (
              <ErrorState error={posts.error} onRetry={() => posts.refetch()} />
            ) : posts.isPending ? (
              <Loading label={t("loading")} />
            ) : (posts.data ?? []).length === 0 ? (
              <EmptyState title={t("noPosts")} description={canEdit ? t("noPostsOwner") : t("noPostsBody")} />
            ) : (
              <div className="grid gap-4 md:grid-cols-[auto_minmax(0,1fr)]">
                <PostsPlan posts={posts.data ?? []} />
                <ul className="divide-y divide-line">
                  {(posts.data ?? []).map((p) => (
                    <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                      <span className="font-medium text-fg">{p.display_name}</span>
                      <span className="text-sm text-fg-muted">{t("looksToward", { dir: t(`dir${bearingName(p.view_azimuth_deg)}`), deg: Math.round(p.view_azimuth_deg) })}</span>
                      {p.distance_km !== null && <span className="text-sm text-fg-muted">{t("km", { km: fmt.num(p.distance_km, 1) })}</span>}
                      {!p.active && <Badge>{t("inactive")}</Badge>}
                      {p.sample && <Badge tone="info">{t("sampleBadge")}</Badge>}
                      {canEdit && <IconButton label={t("editPost", { name: p.display_name })} icon={Pencil} onClick={() => setEditing(p)} className="ms-auto" />}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </Card>
        {volcano && <TemplateCard volcano={volcano.id} canEdit={canEdit} />}
        <ShiftCard settings={settings.data} canEdit={canEdit} />
        <PublishCard settings={settings.data} canEdit={canEdit} />
      </div>
      {editing && volcano && <PostDialog post={editing === "new" ? null : editing} volcano={volcano.id} onClose={() => setEditing(null)} />}
    </>
  );
}

function TemplateCard({ volcano, canEdit }: { volcano: string; canEdit: boolean }) {
  const t = useOT();
  const q = useTemplate(volcano);
  const x = q.data;
  return (
    <Card>
      <CardHeader
        title={t("templateTitle")}
        description={t("templateHint")}
        actions={
          canEdit && q.isSuccess && (
            <Link to={op("settings/template")} className={buttonClass("secondary")}>
              <FileText aria-hidden className="size-4" />
              {t(x ? "editTemplate" : "makeTemplate")}
            </Link>
          )
        }
      />
      <div className="p-4 text-sm">
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : q.isPending ? (
          <Loading label={t("loading")} />
        ) : x ? (
          <>
            <p className="font-medium text-fg">{x.title}</p>
            <p className="text-fg-muted">{t("templateUsedFor", { kinds: x.kinds.map((k) => t(`rkind_${k}`)).join(", "), who: x.updated_by, time: x.updated_at ? fmt.dateTime(x.updated_at) : "" })}</p>
          </>
        ) : (
          <p className="text-fg-muted">{t("templateNone")}</p>
        )}
      </div>
    </Card>
  );
}

function PostsPlan({ posts }: { posts: Post[] }) {
  const t = useOT();
  const size = 280;
  const c = size / 2;
  const R = c - 20;
  const far = Math.max(1, ...posts.map((p) => p.distance_km ?? 0));
  const label = t("planLabel", { count: posts.length });
  return (
    <svg role="img" aria-label={label} width={size + 160} height={size} viewBox={`-80 0 ${size + 160} ${size}`} className="mx-auto block max-w-full">
      <circle cx={c} cy={c} r={R * 0.7} fill="none" stroke="var(--c-line)" />
      <circle cx={c} cy={c} r={R * 0.35} fill="none" stroke="var(--c-line)" strokeDasharray="3 3" />
      {(["N", "E", "S", "W"] as const).map((d, i) => {
        const a = (i * Math.PI) / 2;
        return (
          <text key={d} x={c + Math.sin(a) * (R + 6)} y={c - Math.cos(a) * (R + 6) + 4} fontSize={12} textAnchor="middle" fill="var(--c-fg-muted)">
            {d}
          </text>
        );
      })}
      <path d={`M${c - 9},${c + 6} L${c},${c - 9} L${c + 9},${c + 6} Z`} fill="var(--c-fg-muted)" />
      {posts.map((p) => {
        const from = ((p.view_azimuth_deg + 180) * Math.PI) / 180;
        const r = ((p.distance_km ?? far) / far) * R * 0.7;
        const sx = Math.sin(from);
        const sy = -Math.cos(from);
        const x = c + sx * r;
        const y = c + sy * r;
        const anchor = sx > 0.3 ? "start" : sx < -0.3 ? "end" : "middle";
        const name = p.display_name.length > 18 ? `${p.display_name.slice(0, 17)}…` : p.display_name;
        return (
          <g key={p.id} opacity={p.active ? 1 : 0.45}>
            <line x1={x} y1={y} x2={c + (x - c) * 0.25} y2={c + (y - c) * 0.25} stroke="var(--c-accent)" strokeDasharray="4 3" />
            <circle cx={x} cy={y} r={6} fill="var(--c-accent)" />
            <text x={x + sx * 10} y={y + sy * 12 + 4} fontSize={12} textAnchor={anchor} fill="var(--c-fg)">
              {name}
            </text>
          </g>
        );
      })}
      <text x={c + R * 0.7 * 0.71 + 4} y={c + R * 0.7 * 0.71 + 14} fontSize={12} fill="var(--c-fg-muted)">
        {t("km", { km: fmt.num(far, 1) })}
      </text>
    </svg>
  );
}

function ShiftCard({ settings, canEdit }: { settings: Settings; canEdit: boolean }) {
  const t = useOT();
  const notify = useNotify();
  const save = useSaveSettings();
  const [hours, setHours] = useState(settings.shift_hours);
  const [start, setStart] = useState(settings.shift_start_hour);
  const dirty = hours !== settings.shift_hours || start !== settings.shift_start_hour;
  return (
    <Card>
      <CardHeader title={t("shiftsSettingsTitle")} description={t("shiftsSettingsHint")} />
      <div className="grid gap-4 p-4 md:grid-cols-[auto_minmax(0,1fr)]">
        <ShiftRing hours={hours} start={start} />
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-3">
            <FormField label={t("fShiftHours")}>
              <Select width="auto" disabled={!canEdit} value={String(hours)} onChange={(e) => setHours(Number(e.target.value))} options={[4, 6, 8, 12, 24].map((h) => ({ value: String(h), label: t("hoursN", { n: h }) }))} />
            </FormField>
            <FormField label={t("fShiftStart")}>
              <Select width="auto" disabled={!canEdit} value={String(start)} onChange={(e) => setStart(Number(e.target.value))} options={Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: `${String(h).padStart(2, "0")}:00` }))} />
            </FormField>
          </div>
          <p className="text-xs text-fg-muted">{t("shiftChangeNote")}</p>
          {save.isError && <ErrorState error={save.error} />}
          {canEdit && (
            <div>
              <Button variant="primary" disabled={!dirty} disabledReason={!dirty ? t("nothingChanged") : undefined} loading={save.isPending} onClick={() => save.mutate({ shift_hours: hours, shift_start_hour: start }, { onSuccess: () => notify({ type: "success", header: t("settingsSaved") }) })}>
                {t("save")}
              </Button>
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}

function ShiftRing({ hours, start }: { hours: number; start: number }) {
  const t = useOT();
  const size = 160;
  const c = size / 2;
  const R = c - 18;
  const n = Math.round(24 / hours);
  const at = (h: number) => ((h / 24) * 2 * Math.PI) - Math.PI / 2;
  const arc = (a: number, b: number) => {
    const large = b - a > Math.PI ? 1 : 0;
    return `M${c + R * Math.cos(a)},${c + R * Math.sin(a)} A${R},${R} 0 ${large} 1 ${c + R * Math.cos(b)},${c + R * Math.sin(b)}`;
  };
  const label = t("ringLabel", { n, hours, start: `${String(start).padStart(2, "0")}:00` });
  return (
    <svg role="img" aria-label={label} width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="mx-auto block">
      {n === 1 ? (
        <circle cx={c} cy={c} r={R} fill="none" stroke="var(--c-accent)" strokeWidth={14} />
      ) : (
        Array.from({ length: n }, (_, i) => {
          const a = at(start + i * hours);
          const b = at(start + (i + 1) * hours) - 0.04;
          return <path key={i} d={arc(a, b)} fill="none" strokeWidth={14} stroke="var(--c-accent)" strokeOpacity={i % 2 ? 0.45 : 0.9} />;
        })
      )}
      {[0, 6, 12, 18].map((h) => (
        <text key={h} x={c + (R - 22) * Math.cos(at(h))} y={c + (R - 22) * Math.sin(at(h)) + 4} fontSize={12} textAnchor="middle" fill="var(--c-fg-muted)">
          {String(h).padStart(2, "0")}
        </text>
      ))}
    </svg>
  );
}

function PublishCard({ settings, canEdit }: { settings: Settings; canEdit: boolean }) {
  const t = useOT();
  const notify = useNotify();
  const save = useSaveSettings();
  const groups = useGroups(true);
  const [chosen, setChosen] = useState<string[]>(settings.broadcast_groups);
  const [priority, setPriority] = useState(settings.broadcast_priority);
  const dirty = priority !== settings.broadcast_priority || chosen.join() !== settings.broadcast_groups.join();
  const known = new Set((groups.data ?? []).map((g) => g.id));
  return (
    <Card>
      <CardHeader title={t("publishTitle")} description={t("publishHint")} />
      <div className="flex flex-col gap-3 p-4">
        <fieldset>
          <legend className="mb-1.5 text-sm font-semibold text-fg">{t("fGroups")}</legend>
          {groups.isError ? (
            <p className="text-sm text-fg-muted">{t("groupsUnavailable")}</p>
          ) : groups.isPending ? (
            <Loading label={t("loading")} />
          ) : (groups.data ?? []).length === 0 ? (
            <p className="text-sm text-fg-muted">{t("noGroups")}</p>
          ) : (
            <div className="grid gap-1.5 sm:grid-cols-2">
              {(groups.data ?? []).map((g) => (
                <Checkbox key={g.id} disabled={!canEdit} checked={chosen.includes(g.id)} onChange={(on) => setChosen(on ? [...chosen, g.id] : chosen.filter((x) => x !== g.id))}>
                  {t("groupItem", { name: g.display_name, count: g.member_count })}
                </Checkbox>
              ))}
            </div>
          )}
          {chosen.filter((g) => groups.data && !known.has(g)).map((g) => (
            <p key={g} className="mt-1 text-xs text-warn">{t("groupMissing", { id: g })}</p>
          ))}
        </fieldset>
        <div className="flex">
          <FormField label={t("fPriority")}>
            <Select width="auto" disabled={!canEdit} value={priority} onChange={(e) => setPriority(e.target.value as Settings["broadcast_priority"])} options={(["routine", "advisory"] as const).map((p) => ({ value: p, label: t(`priority_${p}`) }))} />
          </FormField>
        </div>
        {save.isError && <ErrorState error={save.error} />}
        {canEdit && (
          <div>
            <Button variant="primary" disabled={!dirty} disabledReason={!dirty ? t("nothingChanged") : undefined} loading={save.isPending} onClick={() => save.mutate({ broadcast_groups: chosen, broadcast_priority: priority }, { onSuccess: () => notify({ type: "success", header: t("settingsSaved") }) })}>
              {t("save")}
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}

const blankPost = (volcano: string): PostInput => ({ volcano, display_name: "", lat: null, lon: null, elevation_m: null, view_azimuth_deg: 0, distance_km: null, camera_sid: "", active: true, notes: "" });

function PostDialog({ post, volcano, onClose }: { post: Post | null; volcano: string; onClose: () => void }) {
  const t = useOT();
  const save = useSavePost();
  const del = useDeletePost();
  const [confirm, setConfirm] = useState(false);
  const [v, setV] = useState<PostInput>(() => (post ? { volcano: post.volcano, display_name: post.display_name, lat: post.lat, lon: post.lon, elevation_m: post.elevation_m, view_azimuth_deg: post.view_azimuth_deg, distance_km: post.distance_km, camera_sid: post.camera_sid, active: post.active, notes: post.notes } : blankPost(volcano)));
  const set = (p: Partial<PostInput>) => setV((x) => ({ ...x, ...p }));
  const num = (s: string) => (s === "" ? null : Number(s));
  return (
    <>
      <Dialog
        open={!confirm}
        title={post ? t("editPostTitle") : t("addPost")}
        onClose={onClose}
        footer={
          <>
            {post && (
              <Button variant="danger" onClick={() => setConfirm(true)} className="me-auto">
                {t("deletePost")}
              </Button>
            )}
            <Button variant="ghost" onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button variant="primary" loading={save.isPending} disabled={!v.display_name.trim()} disabledReason={!v.display_name.trim() ? t("needName") : undefined} onClick={() => save.mutate({ id: post?.id ?? null, input: v }, { onSuccess: onClose })}>
              {t("save")}
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <FormField label={t("fPostName")}>
              <Input value={v.display_name} maxLength={80} onChange={(e) => set({ display_name: e.target.value })} />
            </FormField>
          </div>
          <FormField label={t("fViewAzimuth")} description={t("fViewAzimuthHint")}>
            <Input type="number" min={0} max={359} value={v.view_azimuth_deg} onChange={(e) => set({ view_azimuth_deg: Math.min(359, Math.max(0, Number(e.target.value) || 0)) })} />
          </FormField>
          <FormField label={t("fDistance")}>
            <Input type="number" min={0} step={0.1} value={v.distance_km ?? ""} onChange={(e) => set({ distance_km: num(e.target.value) })} />
          </FormField>
          <FormField label={t("fLat")}>
            <Input type="number" step={0.0001} value={v.lat ?? ""} onChange={(e) => set({ lat: num(e.target.value) })} />
          </FormField>
          <FormField label={t("fLon")}>
            <Input type="number" step={0.0001} value={v.lon ?? ""} onChange={(e) => set({ lon: num(e.target.value) })} />
          </FormField>
          <FormField label={t("fElevation")}>
            <Input type="number" value={v.elevation_m ?? ""} onChange={(e) => set({ elevation_m: num(e.target.value) })} />
          </FormField>
          <FormField label={t("fCameraSid")} description={t("fCameraSidHint")}>
            <Input value={v.camera_sid} onChange={(e) => set({ camera_sid: e.target.value })} />
          </FormField>
          <div className="sm:col-span-2">
            <FormField label={t("fPostNotes")}>
              <Textarea rows={2} value={v.notes} onChange={(e) => set({ notes: e.target.value })} />
            </FormField>
          </div>
          <Checkbox checked={v.active} onChange={(active) => set({ active })}>
            {t("fActive")}
          </Checkbox>
        </div>
        {save.isError && (
          <div className="mt-3">
            <ErrorState error={save.error} />
          </div>
        )}
      </Dialog>
      <ConfirmDialog
        open={confirm}
        title={t("deletePostTitle")}
        description={t("deletePostBody")}
        confirmLabel={t("deletePost")}
        cancelLabel={t("cancel")}
        busy={del.isPending}
        error={del.error}
        onCancel={() => setConfirm(false)}
        onConfirm={() => del.mutate(post!.id, { onSuccess: onClose })}
      />
    </>
  );
}

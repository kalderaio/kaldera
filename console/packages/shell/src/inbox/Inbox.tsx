import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { keepPreviousData, useInfiniteQuery, useMutation, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { useT } from "@openkaldera/i18n";
import { useMe } from "@openkaldera/sdk";
import { Alert, Button, Checkbox, Container, EmptyState, inputClass, PageHeader, SegmentedControl, Spinner } from "@openkaldera/ui";
import { changeStoredRead, markAllRead, markRead, markUnread } from "../notifications/readState";
import type { AppRegistry } from "../registry";
import { fetchInbox, markInbox, type InboxFilter, type InboxItem, type InboxPage } from "./api";
import { InboxRow } from "./InboxRow";
import { inboxMessages } from "./messages";
import { ALARM_SOURCES } from "./sources";

type Mark = { item: InboxItem; read: boolean } | "all";
const KEY = ["alarms", "inbox"];

/** The person's inbox: what the bell showed, kept by the alarms service, with how each alarm ended. Filters live in the URL. */
export function Inbox({ registry }: { registry: AppRegistry }) {
  const t = useT(inboxMessages);
  const subject = useMe().data?.subject ?? "";
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const set = (key: string, value: string) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (value) n.set(key, value);
        else n.delete(key);
        return n;
      },
      { replace: true },
    );

  // "message", "alarm", or "alarm:<source>".
  const type = params.get("type") ?? "";
  const [kind, source = ""] = type.split(":");
  const filter: InboxFilter = {
    unread: params.get("show") === "unread",
    mine: params.get("mine") === "1",
    kind: kind === "alarm" || kind === "message" ? kind : "",
    source,
    q: params.get("q") ?? "",
  };
  const filtered = filter.unread || filter.mine || filter.kind !== "" || filter.q !== "";

  const [text, setText] = useState(filter.q);
  useEffect(() => {
    const q = text.trim();
    if (q === filter.q) return;
    const timer = setTimeout(() => set("q", q), 300);
    return () => clearTimeout(timer);
  });

  const list = useInfiniteQuery({
    queryKey: [...KEY, filter],
    queryFn: ({ pageParam, signal }) => fetchInbox(filter, pageParam, signal),
    initialPageParam: "",
    getNextPageParam: (p) => p.next || undefined,
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  });
  const pages = list.data?.pages ?? [];
  const items = pages.flatMap((p) => p.items);
  const unread = pages[0]?.unread ?? 0;

  // A filtered page can be empty while older items still match: keep looking until something shows or the end.
  const { hasNextPage, isFetching, isError, fetchNextPage } = list;
  const looking = items.length === 0 && hasNextPage && !isError;
  useEffect(() => {
    if (looking && !isFetching) void fetchNextPage();
  }, [looking, isFetching, fetchNextPage]);

  const mark = useMutation({
    mutationFn: (m: Mark) => markInbox(m === "all" ? { all: true } : { ids: [m.item.id], read: m.read }),
    onSuccess: (r, m) => {
      // Changed in place, so a row read under "Unread" stays until the next refresh instead of jumping away.
      qc.setQueriesData<InfiniteData<InboxPage>>({ queryKey: KEY }, (d) =>
        d && {
          ...d,
          pages: d.pages.map((p) => ({ ...p, unread: r.unread, items: p.items.map((x) => (m === "all" ? { ...x, read: true } : x.id === m.item.id ? { ...x, read: m.read } : x)) })),
        },
      );
      changeStoredRead(subject, (s) =>
        m === "all" ? { ...s, seenAt: Math.max(s.seenAt, markAllRead([], Date.now())), read: [] } : m.item.keys.reduce(m.read ? markRead : markUnread, s),
      );
    },
  });

  return (
    <>
      <PageHeader
        title={t("inbox")}
        description={pages[0] ? `${t("description")} ${t("keep", { days: pages[0].keep_days })}` : t("description")}
        actions={
          <Button onClick={() => mark.mutate("all")} disabled={unread === 0} loading={mark.isPending && mark.variables === "all"}>
            {t("markAllRead")}
          </Button>
        }
      />
      <div className="mb-[var(--d-gap)] flex flex-wrap items-center gap-3">
        <SegmentedControl
          label={t("show")}
          value={filter.unread ? "unread" : "all"}
          options={[
            { value: "all", label: t("all") },
            { value: "unread", label: t("unread") },
          ]}
          onChange={(v) => set("show", v === "unread" ? v : "")}
        />
        <div className="w-56 max-sm:w-full">
          <select aria-label={t("type")} className={inputClass} value={type} onChange={(e) => set("type", e.target.value)}>
            <option value="">{t("everything")}</option>
            <option value="message">{t("messages")}</option>
            <option value="alarm">{t("alarms")}</option>
            <optgroup label={t("alarmsFrom")}>
              {ALARM_SOURCES.map((s) => (
                <option key={s.id} value={`alarm:${s.id}`}>
                  {t(s.label)}
                </option>
              ))}
            </optgroup>
          </select>
        </div>
        <div className="w-64 max-sm:w-full">
          <input type="search" aria-label={t("search")} placeholder={t("searchHint")} maxLength={200} className={inputClass} value={text} onChange={(e) => setText(e.target.value)} />
        </div>
        <Checkbox checked={filter.mine} onChange={(v) => set("mine", v ? "1" : "")}>
          {t("mine")}
        </Checkbox>
        {pages[0] && (
          <p role="status" className="ms-auto text-sm text-fg-muted">
            {unread > 99 ? t("unreadMany") : t("unreadCount", { count: unread })}
          </p>
        )}
      </div>

      {mark.isError && (
        <div className="mb-[var(--d-gap)]">
          <Alert type="error" header={t("markFailed")} onDismiss={mark.reset}>
            {mark.error.message}
          </Alert>
        </div>
      )}
      {isError && (
        <div className="mb-[var(--d-gap)]">
          <Alert type="error" header={t("failed")} action={<Button size="sm" onClick={() => void list.refetch()}>{t("retry")}</Button>}>
            {list.error.message}
          </Alert>
        </div>
      )}

      {items.length > 0 ? (
        <Container flush>
          <ul aria-label={t("inbox")} className="divide-y divide-line">
            {items.map((x) => (
              <InboxRow key={x.id} item={x} appName={(id) => registry.find(id)?.summary.name ?? id} onMark={(read) => mark.mutate({ item: x, read })} />
            ))}
          </ul>
        </Container>
      ) : list.isPending || looking ? (
        <div className="flex justify-center py-16">
          <Spinner label={t("loading")} />
        </div>
      ) : (
        !isError && <EmptyState headingLevel={2} title={t(filtered ? "noMatch" : "empty")} description={t(filtered ? "noMatchBody" : "emptyBody")} />
      )}
      {items.length > 0 && hasNextPage && (
        <div className="mt-[var(--d-gap)] flex justify-center">
          <Button onClick={() => void fetchNextPage()} loading={list.isFetchingNextPage}>
            {t("loadMore")}
          </Button>
        </div>
      )}
    </>
  );
}

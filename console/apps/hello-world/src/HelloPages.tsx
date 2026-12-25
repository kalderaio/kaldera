import { useState } from "react";
import { formatDateTime, formatNumber, useAppNavigate, useRich, useShell, useT } from "@openkaldera/app-sdk";
import { helloWorldMessages } from "./messages";
import { usePlatformPermissions, useStationStatus } from "@openkaldera/sdk";
import { Button, Container, DataTable, Header, KeyValuePairs, SpaceBetween, StatusIndicator } from "@openkaldera/ui";

/**
 * Template pages: reading what the shell provides, calling the platform through the SDK, and building pages from
 * the design system. Every string comes from ./messages.ts; useT re-renders on a language switch. A test fails if a
 * key is missing in either language or if JSX holds hard-coded text.
 */
export function HelloHome() {
  const t = useT(helloWorldMessages);
  const { project, user, notify } = useShell();
  const go = useAppNavigate();
  const stations = useStationStatus();
  const perms = usePlatformPermissions(["registry.network.read", "iam.settings.update"]);
  const answer = (p: string) => (perms.pending ? "…" : perms.can(p) ? t("allowed") : t("notAllowed"));
  const [count, setCount] = useState(0);

  return (
    <SpaceBetween size="l">
      <Header
        variant="h1"
        description={t("aMinimalAppBuilt")}
        actions={
          <>
            <Button onClick={() => go("about")}>{t("howItWorks")}</Button>
            <Button
              variant="primary"
              onClick={() => {
                setCount((c) => c + 1);
                notify({ type: "success", header: t("helloHeader"), content: t("clicked", { count: count + 1 }) });
              }}
            >
              {t("sayHello")}
            </Button>
          </>
        }
      >
        {t("helloWorld")}
      </Header>

      <Container title={t("whatTheShellProvides")}>
        <KeyValuePairs
          columns={4}
          items={[
            { label: t("project"), value: t("nameWithId", { name: project.name, id: project.id }) },
            { label: t("signedInAs"), value: user?.subject ?? "—" },
            { label: t("principal"), value: user?.principal || "—" },
            { label: t("canReadNetwork"), value: answer("registry.network.read") },
            { label: t("canChangeSettings"), value: answer("iam.settings.update") },
            { label: t("now"), value: formatDateTime(new Date()) },
            { label: t("stationCount"), value: t("stationsCount", { count: stations.data?.stations.length ?? 0 }) },
            { label: t("bigNumber"), value: formatNumber(1234567.891) },
          ]}
        />
      </Container>

      <DataTable
        label={t("stations")}
        title={t("stationsThroughTheSdk")}
        description={t("usestationstatusCallsTheDevice")}
        items={stations.data?.stations ?? []}
        loading={stations.isPending}
        trackBy={(s) => s.station_id}
        pageSize={5}
        columns={[
          { id: "id", header: t("colStation"), sortValue: (s) => s.station_id, cell: (s) => <span className="font-medium">{s.station_id}</span> },
          { id: "status", header: t("colStatus"), sortValue: (s) => s.status, cell: (s) => <StatusIndicator status={s.status} /> },
          { id: "channels", header: t("colChannels"), align: "right", sortValue: (s) => s.channels.length, cell: (s) => s.channels.length },
        ]}
      />
    </SpaceBetween>
  );
}

const code = (c: React.ReactNode[]) => <code className="font-mono text-xs">{c}</code>;

export function HelloAbout() {
  const t = useT(helloWorldMessages);
  const rich = useRich(helloWorldMessages);
  return (
    <SpaceBetween size="l">
      <Header variant="h1" description={t("theFilesOfA")}>
        {t("howThisAppWorks")}
      </Header>
      <Container>
        <ul className="flex list-disc flex-col gap-2 ps-5 text-sm text-fg">
          <li>{rich("aboutIndex", { code })}</li>
          <li>{rich("aboutShell", { code })}</li>
          <li>{rich("aboutSdk", { code })}</li>
          <li>{rich("aboutI18n", { code })}</li>
          <li>{t("theAppRunsInside")}</li>
          <li>{rich("aboutShip", { code })}</li>
        </ul>
      </Container>
    </SpaceBetween>
  );
}

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { takeAssistantSnapshot, useAssistantContext, useAssistantSnapshot, useAssistantSnapshotOffered, usePublishedAssistantContext, type AssistantPageContext, type AssistantSnapshot } from "./assistant";

function Page({ ctx }: { ctx: AssistantPageContext | null }) {
  useAssistantContext(ctx);
  return null;
}
function Reader() {
  const ctx = usePublishedAssistantContext();
  return <p>{ctx ? JSON.stringify(ctx) : "none"}</p>;
}

afterEach(cleanup);

describe("useAssistantContext", () => {
  it("publishes while mounted, follows changes and clears on unmount", () => {
    const { rerender } = render(
      <>
        <Page ctx={{ volcano: "volcano1" }} />
        <Reader />
      </>,
    );
    expect(screen.getByText('{"volcano":"volcano1"}')).toBeTruthy();
    rerender(
      <>
        <Page ctx={{ volcano: "volcano1", event: "e1" }} />
        <Reader />
      </>,
    );
    expect(screen.getByText('{"volcano":"volcano1","event":"e1"}')).toBeTruthy();
    rerender(<Reader />);
    expect(screen.getByText("none")).toBeTruthy();
  });
});

function Snap({ take }: { take: AssistantSnapshot | null }) {
  useAssistantSnapshot(take);
  return null;
}
function Offered() {
  return <p>{useAssistantSnapshotOffered() ? "offered" : "not offered"}</p>;
}

describe("useAssistantSnapshot", () => {
  it("offers the page's view only while mounted", async () => {
    const png = new Blob(["x"], { type: "image/png" });
    const take = async () => png;
    const { rerender } = render(
      <>
        <Snap take={take} />
        <Offered />
      </>,
    );
    expect(screen.getByText("offered")).toBeTruthy();
    expect(await takeAssistantSnapshot()).toBe(png);
    rerender(<Offered />);
    expect(screen.getByText("not offered")).toBeTruthy();
    expect(await takeAssistantSnapshot()).toBeNull();
  });
});

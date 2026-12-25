import { describe, expect, it, vi } from "vitest";
import { HUB_MESSAGE, connectHub, originOf, type HubEvent } from "./hubSession";

const HUB = "https://notebooks.example.org";

function setup(getToken: () => Promise<string>) {
  const target = new EventTarget() as unknown as Window;
  const events: HubEvent[] = [];
  const stop = connectHub(HUB, getToken, (e) => events.push(e), target);
  const source = { postMessage: vi.fn() };
  const send = (data: unknown, origin = HUB) => target.dispatchEvent(new MessageEvent("message", { data, origin, source: source as unknown as Window }));
  return { events, stop, source, send };
}

describe("signing in to the notebook hub", () => {
  it("answers the hub's request with a token, to the hub's origin only", async () => {
    const { source, send } = setup(async () => "nb-token");
    send({ type: HUB_MESSAGE.ready });
    await vi.waitFor(() => expect(source.postMessage).toHaveBeenCalledWith({ type: HUB_MESSAGE.token, token: "nb-token" }, HUB));
  });

  it("ignores messages from any other origin", async () => {
    const getToken = vi.fn(async () => "nb-token");
    const { source, send, events } = setup(getToken);
    send({ type: HUB_MESSAGE.ready }, "https://evil.example");
    send({ type: HUB_MESSAGE.signedIn }, "https://evil.example");
    await Promise.resolve();
    expect(getToken).not.toHaveBeenCalled();
    expect(source.postMessage).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it("reports sign-in, renewal and refusal, including an exchange IAM refused", async () => {
    const { send, events, stop } = setup(async () => {
      throw new Error("forbidden: not an app user");
    });
    send({ type: HUB_MESSAGE.signedIn });
    send({ type: HUB_MESSAGE.renewed });
    send({ type: HUB_MESSAGE.refused, status: 403 });
    send({ type: HUB_MESSAGE.ready });
    await vi.waitFor(() => expect(events).toHaveLength(4));
    expect(events).toEqual([{ kind: "signed-in" }, { kind: "renewed" }, { kind: "refused", reason: "HTTP 403" }, { kind: "refused", reason: "forbidden: not an app user" }]);
    stop();
    send({ type: HUB_MESSAGE.signedIn });
    expect(events).toHaveLength(4);
  });

  it("takes the hub origin only from an http(s) URL", () => {
    expect(originOf("https://notebooks.example.org/hub/")).toBe(HUB);
    expect(originOf("http://localhost:8000")).toBe("http://localhost:8000");
    expect(originOf("javascript:alert(1)")).toBe("");
    expect(originOf("")).toBe("");
  });
});

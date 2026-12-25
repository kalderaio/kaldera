import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { AboutSection } from "./AboutSection";
import { isTyping, loadRunbooks, Markdown, parseBlocks, summarise } from ".";

const doc = `# Pilot acceptance

For the team running the **shadow** period. See [the guide](https://example.org/guide) and \`make check\`.

## Steps

1. Record the capture;
2. inspect it.

- one
- two
  continued

\`\`\`sh
screamcap record -out /srv
\`\`\`

| Criterion | Target |
|---|---|
| Completeness | 99.5% |

> A note.
`;

describe("markdown", () => {
  it("parses the subset the runbooks use", () => {
    expect(parseBlocks(doc).map((b) => b.kind)).toEqual(["heading", "paragraph", "heading", "list", "list", "code", "table", "quote"]);
    const lists = parseBlocks(doc).filter((b) => b.kind === "list");
    expect(lists[0]).toMatchObject({ ordered: true, items: ["Record the capture;", "inspect it."] });
    expect(lists[1]).toMatchObject({ ordered: false, items: ["one", "two continued"] });
    expect(parseBlocks(doc).find((b) => b.kind === "table")).toMatchObject({ header: ["Criterion", "Target"], rows: [["Completeness", "99.5%"]] });
  });

  it("summarises a document by its title and first paragraph, in plain text", () => {
    expect(summarise(doc)).toEqual({ title: "Pilot acceptance", summary: "For the team running the shadow period. See the guide and make check." });
  });

  it("renders text only: HTML in the source stays text, and only web and mail links are links", () => {
    const { container } = render(<Markdown source={'<script>alert(1)</script> <img src=x onerror=alert(1)> [x](javascript:alert(1)) [y](https://ok.example)'} />);
    expect(container.querySelector("script, img")).toBeNull();
    expect(container.textContent).toContain("<script>alert(1)</script>");
    const links = [...container.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(links).toEqual(["https://ok.example"]);
  });

  it("shows a task list's boxes and not the brackets", () => {
    const { container } = render(<Markdown source={"- [ ] Address plan\n- [x] Disks"} />);
    expect(container.textContent).toBe("☐Address plan☑Disks");
  });

  it("renders headings below the drawer's own, and code and tables", () => {
    const { container } = render(<Markdown source={doc} />);
    expect(container.querySelector("h3")?.textContent).toBe("Pilot acceptance");
    expect(container.querySelector("h4")?.textContent).toBe("Steps");
    expect(container.querySelector("pre code")?.textContent).toBe("screamcap record -out /srv");
    expect(container.querySelectorAll("th")).toHaveLength(2);
    expect(container.querySelector("strong")?.textContent).toBe("shadow");
  });
});

describe("runbooks", () => {
  it("are loaded, titled from their heading, and sorted", async () => {
    const r = await loadRunbooks({
      "/x/runbooks/office-cluster.md": async () => "# Office cluster\n\nBuilding the three servers.",
      "/x/runbooks/acceptance.md": async () => doc,
      "/x/runbooks/untitled.md": async () => "no heading",
    });
    expect(r.map((x) => [x.id, x.title])).toEqual([
      ["office-cluster", "Office cluster"],
      ["acceptance", "Pilot acceptance"],
      ["untitled", "untitled"],
    ]);
  });
});

describe("the ? shortcut", () => {
  it("is not taken while typing", () => {
    const input = document.createElement("input");
    const area = document.createElement("textarea");
    const div = document.createElement("div");
    const editable = document.createElement("div");
    editable.contentEditable = "true";
    expect([isTyping(input), isTyping(area), isTyping(div), isTyping(null)]).toEqual([true, true, false, false]);
    // jsdom does not implement isContentEditable; a browser does.
    Object.defineProperty(editable, "isContentEditable", { value: true });
    expect(isTyping(editable)).toBe(true);
  });
});

describe("about", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows the release the console's nginx serves at /version, not one fixed at build time", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ release: "1.4.1", commit: "0123456789abcdef", inputs: "sha256:aa" })));
    vi.stubGlobal("fetch", fetch);
    render(<AboutSection region={{ id: "id-obs", name: "Main City" } as never} />);
    expect(await screen.findByText("Kaldera 1.4.1")).toBeTruthy();
    expect(screen.getByText("0123456789ab")).toBeTruthy();
    expect(fetch.mock.calls[0][0]).toBe("/version");
  });

  it("is a development build when nothing serves the release", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ release: "0.0.0-dev" }))));
    render(<AboutSection region={{ id: "id-obs", name: "Main City" } as never} />);
    expect(await screen.findByText("Kaldera, development build")).toBeTruthy();
  });
});

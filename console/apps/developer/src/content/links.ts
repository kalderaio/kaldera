/**
 * Links between documents. At build time a relative link (`other.md#part`, `../x/y.yaml`) is resolved against
 * the file it appears in and rewritten to a `dev:` href naming what it points at (`dev:guide/<id>#part`), so the
 * browser never sees repository paths. In the app, a `dev:` href becomes a route.
 */

/** A heading's anchor, as the usual Markdown hosts make it: lower case, punctuation dropped, spaces to hyphens. */
export function slug(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[`*~]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

const posix = {
  dirname: (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : ""),
  join(dir: string, rel: string): string {
    const out: string[] = dir ? dir.split("/") : [];
    for (const seg of rel.split("/")) {
      if (seg === "" || seg === ".") continue;
      if (seg === "..") out.pop();
      else out.push(seg);
    }
    return out.join("/");
  },
};

const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

/**
 * Rewrites the relative links of a Markdown file. `from` is the file's path, `targets` maps a repository path (a
 * file, or a directory without the trailing slash) to its `dev:` href. A path with no target becomes
 * `dev:file/<path>`, shown as text. Links inside code are left alone.
 */
export function rewriteLinks(md: string, from: string, targets: Record<string, string>): string {
  const dir = posix.dirname(from);
  let fenced = false;
  return md
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
      if (fenced || !line.includes("](")) return line;
      return line
        .split(/(`[^`]*`)/)
        .map((part) =>
          part.startsWith("`")
            ? part
            : part.replace(/\]\(([^)\s]+)\)/g, (whole, target: string) => {
                if (EXTERNAL.test(target) || target.startsWith("#")) return whole;
                const [path = "", anchor] = target.split("#");
                const repo = posix.join(dir, path).replace(/\/$/, "");
                const href = targets[repo] ?? `dev:file/${repo}`;
                return `](${href}${anchor ? `#${anchor}` : ""})`;
              }),
        )
        .join("");
    })
    .join("\n");
}

export type Resolved =
  | { kind: "route"; to: string; page: string; anchor?: string }
  | { kind: "anchor"; id: string }
  | { kind: "external"; href: string }
  | { kind: "file"; path: string };

const PAGES: Record<string, string> = { guide: "guides", api: "api", sdk: "sdks", guides: "guides", sdks: "sdks", authorization: "authorization" };

/** Where a link in a document goes: a page of this app (under `base`), an anchor on this page, the web, or a file. */
export function resolveHref(href: string, base: string): Resolved {
  if (href.startsWith("#")) return { kind: "anchor", id: decodeURIComponent(href.slice(1)) };
  if (href.startsWith("dev:")) {
    const [rest = "", anchor] = href.slice(4).split("#");
    if (rest.startsWith("file/")) return { kind: "file", path: rest.slice(5) };
    const [kind = "", id] = rest.split(/\/(.*)/s);
    const section = PAGES[kind];
    if (section) {
      const page = id ? `${section}/${id}` : section;
      return { kind: "route", to: `${base}/${page}${anchor ? `#${anchor}` : ""}`, page, anchor };
    }
    return { kind: "file", path: rest };
  }
  if (/^(https?:|mailto:)/i.test(href)) return { kind: "external", href };
  return { kind: "file", path: href };
}

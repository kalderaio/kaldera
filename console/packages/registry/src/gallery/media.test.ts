import { describe, expect, it } from "vitest";
import { checkUpload, classifyFile, extensionOf, galleryItems, type Attachment } from "./media";

const att = (id: string, over: Partial<Attachment> = {}): Attachment => ({
  id,
  name: "",
  object_type: "asset",
  object_id: "ast-1",
  kind: "photo",
  filename: `${id}.jpg`,
  content_type: "image/jpeg",
  size: 1000,
  sha256: "abc",
  captured_at: "",
  uploaded: "2026-11-01T00:00:00Z",
  uploader: "u",
  classification: "internal",
  metadata_stripped: true,
  ...over,
});

describe("gallery files", () => {
  it("picks the upload kind from the type, or the extension when the browser gives none", () => {
    expect(classifyFile({ name: "a.JPG", type: "image/jpeg" })).toEqual({ contentType: "image/jpeg", kind: "photo" });
    expect(classifyFile({ name: "clip.mp4", type: "" })).toEqual({ contentType: "video/mp4", kind: "video" });
    expect(classifyFile({ name: "log.csv", type: "application/vnd.ms-excel" })).toEqual({ contentType: "text/csv", kind: "document" });
    expect(classifyFile({ name: "photo.heic", type: "image/heic" })).toBeNull();
  });

  it("refuses files over their kind's limit", () => {
    expect(checkUpload({ name: "a.png", type: "image/png", size: 26 << 20 })).toEqual({ ok: false, reason: "size", limitMb: 25 });
    expect(checkUpload({ name: "a.zip", type: "application/zip", size: 1 })).toEqual({ ok: false, reason: "type" });
    expect(checkUpload({ name: "m.pdf", type: "application/pdf", size: 1 })).toMatchObject({ ok: true, kind: "document" });
    // A video is allowed up to 2 GB (2 << 30 is negative in JavaScript's 32-bit shifts).
    expect(checkUpload({ name: "v.mp4", type: "video/mp4", size: 1.5 * 1024 ** 3 })).toMatchObject({ ok: true, kind: "video" });
  });

  it("lists one object's attachments newest first, with counts per filter", () => {
    const all = [
      att("old", { captured_at: "2026-01-01T00:00:00Z" }),
      att("new", { uploaded: "2026-11-20T00:00:00Z" }),
      att("vid", { kind: "video", content_type: "video/mp4", uploaded: "2026-11-10T00:00:00Z" }),
      att("doc", { kind: "document", content_type: "application/pdf", uploaded: "2026-11-05T00:00:00Z" }),
      att("other", { object_id: "ast-2" }),
    ];
    const g = galleryItems(all, "asset", "ast-1", "all");
    expect(g.items.map((a) => a.id)).toEqual(["new", "vid", "doc", "old"]);
    expect(g.counts).toEqual({ all: 4, photo: 2, video: 1, file: 1 });
    expect(galleryItems(all, "asset", "ast-1", "file").items.map((a) => a.id)).toEqual(["doc"]);
  });

  it("labels file tiles by extension", () => {
    expect(extensionOf("manual.pdf")).toBe("PDF");
    expect(extensionOf("README")).toBe("FILE");
  });
});

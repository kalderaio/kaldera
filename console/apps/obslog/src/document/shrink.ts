/** Makes a chosen photo small enough to keep with a report: JPEG, at most 1600 px on its long side. Small PNGs, such as logos, stay as they are. */
const LONGEST = 1600;
const KEEP_BELOW = 300_000;

const base64 = (b: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(new Error("unreadable"));
    r.readAsDataURL(b);
  });

export async function pictureData(file: File): Promise<string> {
  if (/^image\/(png|jpeg)$/.test(file.type) && file.size <= KEEP_BELOW) return base64(file);
  const img = await createImageBitmap(file);
  const k = Math.min(1, LONGEST / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.round(img.width * k);
  c.height = Math.round(img.height * k);
  const g = c.getContext("2d");
  if (!g) throw new Error("no canvas");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  img.close();
  const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.85));
  if (!blob) throw new Error("no picture");
  return base64(blob);
}

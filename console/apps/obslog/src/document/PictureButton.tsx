import { useRef, useState } from "react";
import { ImagePlus } from "lucide-react";
import { Button } from "@openkaldera/ui";
import { useAddPicture } from "../api/hooks";
import { useOT } from "../text";
import { pictureData } from "./shrink";

export function PictureButton({ label, onPicture }: { label: string; onPicture: (id: string) => void }) {
  const t = useOT();
  const add = useAddPicture();
  const input = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const [unreadable, setUnreadable] = useState(false);
  const take = async (file?: File) => {
    if (!file) return;
    setUnreadable(false);
    setReading(true);
    try {
      add.mutate(await pictureData(file), { onSuccess: onPicture });
    } catch {
      setUnreadable(true);
    } finally {
      setReading(false);
    }
  };
  const error = unreadable ? t("pictureUnreadable") : add.error?.message;
  return (
    <div className="flex flex-col items-start gap-1">
      <Button size="sm" loading={reading || add.isPending} onClick={() => input.current?.click()}>
        <ImagePlus aria-hidden className="size-4" />
        {label}
      </Button>
      <input
        ref={input}
        type="file"
        accept="image/*"
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          void take(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
    </div>
  );
}

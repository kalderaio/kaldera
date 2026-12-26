import { useRef, useState, type DragEvent, type FormEvent } from "react";
import { ImageUp, Trash2 } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { Avatar, changeMyPassword, NewPasswordForm, useMe, useRemoveMyAvatar, useRenameMe, useSetMyAvatar } from "@openkaldera/sdk";
import { Button, Container, ErrorState, Field, inputClass, Loading, PageHeader } from "@openkaldera/ui";
import { accessMessages } from "../messages";
import { SecurityCard } from "./SecurityCard";

const ACCEPT = "image/jpeg,image/png,.jpg,.jpeg,.png";
const MAX_BYTES = 5 << 20;

/**
 * Your own profile. IAM crops, shrinks and re-encodes the picture, so no camera or location data is kept.
 * Only signed-in staff see it.
 */
export function ProfilePage() {
  const t = useT(accessMessages);
  const me = useMe();
  if (me.isPending) return <Loading />;
  if (me.isError) return <ErrorState error={me.error} onRetry={() => me.refetch()} />;
  const email = me.data.subject;
  return (
    <>
      <PageHeader title={t("profileTitle")} description={t("profileDescription")} />
      {me.data.kind !== "user" ? (
        <Container>
          <p className="text-sm text-fg-muted">{t("profileTokenSession")}</p>
        </Container>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <PictureCard email={email} version={me.data.avatar_version} />
          <NameCard email={email} name={me.data.display_name ?? ""} />
          <div className="lg:col-span-2">
            <PasswordCard />
          </div>
          <div className="lg:col-span-2">
            <SecurityCard />
          </div>
        </div>
      )}
    </>
  );
}

function PictureCard({ email, version }: { email: string; version?: number | null }) {
  const t = useT(accessMessages);
  const set = useSetMyAvatar();
  const remove = useRemoveMyAvatar();
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const upload = (f: File | undefined) => {
    setError(null);
    if (!f) return;
    if (!/^image\/(jpeg|png)$/.test(f.type) && !/\.(jpe?g|png)$/i.test(f.name)) return setError(t("pictureFormat"));
    if (f.size > MAX_BYTES) return setError(t("pictureTooLarge"));
    set.mutate(f, { onError: (e) => setError(e instanceof Error ? e.message : String(e)) });
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    upload(e.dataTransfer.files[0]);
  };

  return (
    <Container title={t("pictureTitle")} description={t("pictureDescription")}>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={`flex flex-wrap items-center gap-5 rounded-lg border-2 border-dashed p-4 ${dragging ? "border-accent bg-accent-soft" : "border-transparent"}`}
      >
        <Avatar email={email} version={version} size={96} />
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => input.current?.click()} loading={set.isPending}>
              {!set.isPending && <ImageUp aria-hidden className="size-4" />}
              {version ? t("pictureChange") : t("pictureUpload")}
            </Button>
            {version && (
              <Button onClick={() => remove.mutate()} loading={remove.isPending}>
                {!remove.isPending && <Trash2 aria-hidden className="size-4" />}
                {t("pictureRemove")}
              </Button>
            )}
          </div>
          <p className="text-xs text-fg-muted">{t("pictureHint")}</p>
        </div>
        <input
          ref={input}
          type="file"
          accept={ACCEPT}
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          onChange={(e) => {
            upload(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      </div>
      {error && (
        <p role="alert" className="mt-3 text-sm text-bad">
          {error}
        </p>
      )}
    </Container>
  );
}

function PasswordCard() {
  const t = useT(accessMessages);
  const [saved, setSaved] = useState(false);
  return (
    <Container title={t("passwordTitle")} description={t("myPasswordDescription")}>
      <div className="flex max-w-md flex-col gap-3">
        <NewPasswordForm
          askCurrent
          submitLabel={t("myPasswordSave")}
          onSubmit={async (password, current) => {
            setSaved(false);
            await changeMyPassword(current, password);
            setSaved(true);
          }}
        />
        <p role="status" className="text-sm text-ok">
          {saved ? t("myPasswordSaved") : ""}
        </p>
      </div>
    </Container>
  );
}

function NameCard({ email, name }: { email: string; name: string }) {
  const t = useT(accessMessages);
  const rename = useRenameMe();
  const [value, setValue] = useState(name);
  const [saved, setSaved] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setSaved(false);
    rename.mutate(value.trim(), { onSuccess: () => setSaved(true) });
  };
  return (
    <Container title={t("nameTitle")} description={t("nameDescription")}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label={t("displayName")} hint={t("displayNameHint")}>
          <input className={inputClass} value={value} maxLength={120} onChange={(e) => { setValue(e.target.value); setSaved(false); }} />
        </Field>
        <Field label={t("email")} hint={t("emailFixed")}>
          <input className={inputClass} value={email} disabled />
        </Field>
        <div className="flex items-center gap-3">
          <Button type="submit" variant="primary" disabled={value.trim() === name} loading={rename.isPending}>
            {t("saveName")}
          </Button>
          {saved && <span role="status" className="text-sm text-ok">{t("nameSaved")}</span>}
        </div>
        {rename.error && <ErrorState error={rename.error} />}
      </form>
    </Container>
  );
}

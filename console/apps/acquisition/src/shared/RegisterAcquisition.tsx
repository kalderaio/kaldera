import { useState } from "react";
import { Plus } from "lucide-react";
import { AcquisitionDialog, useCreateAnywhere, type NetworkDocument } from "@openkaldera/registry";
import { Button, TextLink } from "@openkaldera/ui";
import { useAcquisitionT } from "../text";

/** The Register acquisition button and its form; disabled with the reason for those who may not register one. */
export function RegisterAcquisition({ doc }: { doc: NetworkDocument }) {
  const t = useAcquisitionT();
  const [open, setOpen] = useState(false);
  const { reason } = useCreateAnywhere(doc, "registry.acquisitions.create");
  return (
    <>
      <Button variant="primary" onClick={() => setOpen(true)} disabled={!!reason} disabledReason={reason}>
        <Plus aria-hidden className="size-4" />
        {t("register")}
      </Button>
      {open && <AcquisitionDialog open onClose={() => setOpen(false)} doc={doc} registerComputer={<RegisterComputerLink />} />}
    </>
  );
}

export function RegisterComputerLink() {
  const t = useAcquisitionT();
  return (
    <TextLink to="/assets">
      {t("registerComputer")}
    </TextLink>
  );
}

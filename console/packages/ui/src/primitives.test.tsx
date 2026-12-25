import { describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Button, Field, IconButton } from "./primitives";
import { FormField, Select, Toggle } from "./forms";
import { PasswordInput } from "./PasswordInput";
import { ConfirmDialog, Dialog } from "./overlay/Dialog";
import { Drawer } from "./overlay/Drawer";
import { X } from "lucide-react";

describe("Button", () => {
  it("keeps focus while loading and ignores clicks and form submits", async () => {
    const user = userEvent.setup();
    const submit = vi.fn((e: SubmitEvent) => e.preventDefault());
    render(
      <form onSubmit={(e) => submit(e.nativeEvent as SubmitEvent)}>
        <input aria-label="Name" />
        <Button type="submit" loading>
          Save
        </Button>
      </form>,
    );
    const button = screen.getByRole("button", { name: "Save" });
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    button.focus();
    await user.keyboard("{Enter}");
    await user.click(button);
    await user.type(screen.getByRole("textbox", { name: "Name" }), "x{Enter}");
    expect(submit).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Name" }));
  });

  it("explains why it is disabled and stays focusable", async () => {
    const onClick = vi.fn();
    render(
      <Button disabled disabledReason="Only administrators can deploy." onClick={onClick}>
        Deploy
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Deploy", description: "Only administrators can deploy." });
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("names an icon button by its required label", () => {
    render(<IconButton label="Close" icon={X} />);
    expect(screen.getByRole("button", { name: "Close" }).getAttribute("title")).toBe("Close");
  });

  it("swaps an icon button's icon for the spinner while loading", () => {
    const { container, rerender } = render(<IconButton label="Refresh" icon={X} />);
    expect(container.querySelector(".lucide-x")).toBeTruthy();
    rerender(<IconButton label="Refresh" icon={X} loading />);
    const button = screen.getByRole("button", { name: "Refresh" });
    expect(button.querySelectorAll("svg")).toHaveLength(1);
    expect(button.querySelector(".animate-spin")).toBeTruthy();
    expect(button.className).toContain("size-[var(--d-icon)]");
  });

  it("shows a disabled icon button's reason as its tooltip and keeps the label as its name", () => {
    render(<IconButton label="Delete" icon={X} disabled disabledReason="Released programs cannot be deleted." />);
    const button = screen.getByRole("button", { name: "Delete", description: "Released programs cannot be deleted." });
    expect(button.getAttribute("title")).toBe("Released programs cannot be deleted.");
  });
});

describe("Select", () => {
  const options = [{ value: "a", label: "Alpha" }];
  it("fills its container by default and sizes to its options with width auto", () => {
    render(
      <>
        <Select aria-label="Full" options={options} />
        <Select aria-label="Auto" options={options} width="auto" />
      </>,
    );
    expect(screen.getByRole("combobox", { name: "Full" }).className).toContain("w-full");
    expect(screen.getByRole("combobox", { name: "Auto" }).className).not.toContain("w-full");
  });
});

describe("Field", () => {
  it("names the control by the label alone and describes it with the hint and the error", () => {
    render(
      <Field label="Subject" hint="e.g. station:ST01" error="Required">
        <input />
      </Field>,
    );
    const input = screen.getByRole("textbox", { name: "Subject", description: "e.g. station:ST01 Required" });
    expect(input.getAttribute("aria-invalid")).toBe("true");
  });

  it("keeps a password toggle out of the field's name", () => {
    render(
      <Field label="Password">
        <PasswordInput />
      </Field>,
    );
    const input = screen.getByLabelText("Password");
    expect(input.getAttribute("type")).toBe("password");
    expect(input.getAttribute("spellcheck")).toBe("false");
    expect(input.getAttribute("autocomplete")).toBe("current-password");
    expect(screen.getByRole("button", { name: "Show password" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("links FormField's description and constraint text", () => {
    render(
      <FormField label="Address" description="Where it runs" constraintText="host:port">
        <input />
      </FormField>,
    );
    expect(screen.getByRole("textbox", { name: "Address", description: "Where it runs host:port" })).toBeTruthy();
  });
});

describe("Toggle", () => {
  it("is one switch named by its label", async () => {
    function Harness() {
      const [on, setOn] = useState(false);
      return (
        <Toggle checked={on} onChange={setOn}>
          Follow
        </Toggle>
      );
    }
    render(<Harness />);
    const sw = screen.getByRole("switch", { name: "Follow" });
    expect(sw.getAttribute("aria-checked")).toBe("false");
    await userEvent.click(screen.getByText("Follow"));
    expect(sw.getAttribute("aria-checked")).toBe("true");
  });
});

describe("ConfirmDialog", () => {
  it("is an alert dialog that starts on Cancel for a destructive action", async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(<ConfirmDialog open title="Revoke token?" confirmLabel="Revoke" onConfirm={onConfirm} onCancel={onCancel} />);
    screen.getByRole("alertdialog", { name: "Revoke token?" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
    await userEvent.keyboard("{Enter}");
    expect(onCancel).toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("disables confirm with a reason that stays reachable", async () => {
    const onConfirm = vi.fn();
    render(<ConfirmDialog open title="Delete?" confirmLabel="Delete" confirmDisabledReason="Enter a reason." onConfirm={onConfirm} onCancel={() => {}} />);
    const confirm = screen.getByRole("button", { name: "Delete", description: "Enter a reason." });
    expect(confirm.getAttribute("aria-disabled")).toBe("true");
    expect(confirm.getAttribute("title")).toBe("Enter a reason.");
    await userEvent.click(confirm);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("puts a secondary action between Cancel and confirm, and Escape only closes", async () => {
    const user = userEvent.setup();
    const onSecondary = vi.fn();
    const onCancel = vi.fn();
    render(
      <ConfirmDialog
        open
        tone="primary"
        title="Changed elsewhere"
        confirmLabel="Save mine over it"
        secondaryAction={{ label: "Load their version", onClick: onSecondary }}
        onConfirm={() => {}}
        onCancel={onCancel}
      />,
    );
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Load their version" }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Save mine over it" }));
    await user.keyboard("{Escape}");
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSecondary).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Load their version" }));
    expect(onSecondary).toHaveBeenCalledTimes(1);
  });

  it("shows a string error as is and an API error with its hint", () => {
    const { rerender } = render(<ConfirmDialog open title="Delete?" confirmLabel="Delete" error="Name taken" onConfirm={() => {}} onCancel={() => {}} />);
    expect(screen.getByRole("alert").textContent).toBe("Name taken");
    const err = Object.assign(new Error("Forbidden"), { status: 403 });
    rerender(<ConfirmDialog open title="Delete?" confirmLabel="Delete" error={err} onConfirm={() => {}} onCancel={() => {}} />);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Forbidden");
    expect(alert.textContent).toContain("permission");
  });
});

describe("Escape with stacked overlays", () => {
  it("closes only the dialog on top of a drawer", async () => {
    const user = userEvent.setup();
    function Harness() {
      const [drawer, setDrawer] = useState(true);
      const [dialog, setDialog] = useState(true);
      return (
        <Drawer open={drawer} title="Edit" onClose={() => setDrawer(false)}>
          <input aria-label="Name" />
          <Dialog open={dialog} title="Confirm" onClose={() => setDialog(false)}>
            <input aria-label="Reason" />
          </Dialog>
        </Drawer>
      );
    }
    render(<Harness />);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Confirm" })).toBeNull());
    expect(screen.getByRole("dialog", { name: "Edit" })).toBeTruthy();
  });
});

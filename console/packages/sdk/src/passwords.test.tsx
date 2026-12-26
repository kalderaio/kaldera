import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "@openkaldera/i18n";
import { ApiError } from "./api";
import { NewPasswordForm, passwordProblem, replaceTemporaryPassword } from "./passwords";

afterEach(() => vi.unstubAllGlobals());

const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = () => fireEvent.click(screen.getByRole("button", { name: "Save" }));

describe("passwords", () => {
  it("counts characters for the minimum and bytes for the maximum", () => {
    expect(passwordProblem("elevenchars")).toBe("errShort");
    expect(passwordProblem("twelve chars")).toBeNull();
    expect(passwordProblem("x".repeat(72))).toBeNull();
    expect(passwordProblem("é".repeat(37))).toBe("errLong");
  });

  it("goes on with a second factor or a session after a temporary password", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ mfa: "enrol", ticket: "t2", ticket_expires_at: "x", methods: ["totp"] })));
    vi.stubGlobal("fetch", fetch);
    expect(await replaceTemporaryPassword("t1", "a password of my own")).toMatchObject({ mfa: "enrol", ticket: "t2" });
    expect(fetch).toHaveBeenCalledWith("/api/iam/v1/auth/password", expect.objectContaining({ method: "POST", body: JSON.stringify({ ticket: "t1", password: "a password of my own" }) }));
  });

  it("sends only a password that is long enough, new and typed twice the same", async () => {
    setLocale("en");
    const onSubmit = vi.fn(async (_password: string, current: string) => {
      if (current === "wrong") throw new ApiError(403, "x", "wrong_password");
    });
    render(<NewPasswordForm askCurrent submitLabel="Save" onSubmit={onSubmit} />);
    type("Current password", "wrong");
    type("New password", "short");
    type("Repeat the new password", "short");
    save();
    expect(screen.getByText("Use at least 12 characters.")).toBeTruthy();
    type("New password", "a password of my own");
    type("Repeat the new password", "a password of my won");
    save();
    expect(screen.getByText("The two passwords are not the same.")).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();
    type("Repeat the new password", "a password of my own");
    save();
    await screen.findByText("The current password is not right.");
    type("Current password", "the old password");
    save();
    await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>("New password").value).toBe(""));
    expect(onSubmit).toHaveBeenLastCalledWith("a password of my own", "the old password");
  });
});

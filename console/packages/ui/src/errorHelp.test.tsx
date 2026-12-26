import { act, cleanup, render, screen } from "@testing-library/react";
import { setLocale } from "@openkaldera/i18n";
import { afterEach, describe, expect, it } from "vitest";
import { ErrorNote, ErrorState, errorHelp, errorSummary } from "./index";

const refusal = (code: string, message: string) => Object.assign(new Error(message), { status: 403, code, requestId: "9f2c41d0" });

afterEach(() => {
  cleanup();
  act(() => setLocale("en"));
});

describe("errors with a code of the catalogue", () => {
  it("say why, what to do and what to quote", () => {
    render(<ErrorState error={refusal("obslog.two_person_rule", "the report's author cannot sign it")} />);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("the report's author cannot sign it");
    expect(alert.textContent).toContain("Ask another reviewer to sign it.");
    expect(alert.textContent).toContain("Code obslog.two_person_rule · Request 9f2c41d0");
  });

  it("are explained in the person's language", () => {
    act(() => setLocale("id"));
    render(<ErrorNote error={refusal("obslog.two_person_rule", "the report's author cannot sign it")} />);
    expect(screen.getByRole("alert").textContent).toContain("Minta peninjau lain untuk menandatanganinya.");
  });

  it("fit a notification", () => {
    expect(errorSummary(refusal("obslog.two_person_rule", "the author cannot sign it"))).toBe("the author cannot sign it. Ask another reviewer to sign it.");
  });
});

it("leaves a plain mistake, an unknown code and other errors to their own words", () => {
  for (const e of [refusal("invalid_field", "days must be from 1 to 30"), refusal("toString", "days must be from 1 to 30"), new Error("days must be from 1 to 30")]) {
    expect(errorHelp(e)).toBeNull();
    expect(errorSummary(e)).toBe("days must be from 1 to 30");
  }
  const { container } = render(<ErrorNote error={null} />);
  expect(container.innerHTML).toBe("");
});

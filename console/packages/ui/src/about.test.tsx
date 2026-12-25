import { afterEach, beforeEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setLocale } from "@openkaldera/i18n";
import { AboutButton } from "./about";

beforeEach(() => setLocale("en"));
afterEach(cleanup);

it("opens what the page answers, and closes with Escape back on its button", async () => {
  render(<AboutButton question="Is it tilting?" body="Daily tilt." />);
  const button = screen.getByRole("button", { name: "About this page" });
  expect(screen.queryByText("Is it tilting?")).toBeNull();
  await userEvent.click(button);
  expect(screen.getByRole("status").textContent).toBe("Is it tilting?Daily tilt.");
  expect(button.getAttribute("aria-expanded")).toBe("true");
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByText("Is it tilting?")).toBeNull();
  expect(document.activeElement).toBe(button);
});

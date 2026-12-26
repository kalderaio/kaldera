import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CodeInput } from "./CodeInput";
import { Field } from "./primitives";

afterEach(cleanup);

function Harness({ done }: { done: (v: string) => void }) {
  const [v, setV] = useState("");
  return (
    <Field label="Code" hint="Six digits">
      <CodeInput value={v} onChange={setV} onComplete={done} />
    </Field>
  );
}

it("is one labelled field that keeps the digits of what is typed or pasted, and says once when it is full", () => {
  const done = vi.fn();
  render(<Harness done={done} />);
  const input = screen.getByLabelText<HTMLInputElement>("Code");
  expect(input.getAttribute("autocomplete")).toBe("one-time-code");
  expect(input.getAttribute("aria-describedby")).toBeTruthy();
  fireEvent.change(input, { target: { value: "12a" } });
  expect(input.value).toBe("12");
  expect(done).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "123 4567" } });
  expect(input.value).toBe("123456");
  fireEvent.change(input, { target: { value: "1234567" } });
  expect(done.mock.calls).toEqual([["123456"]]);
});

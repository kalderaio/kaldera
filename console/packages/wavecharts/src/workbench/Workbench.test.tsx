import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { WaveClient } from "../client";
import { encodeWaveform } from "../format";
import { Workbench, type FiSource } from "./Workbench";

const T0 = Date.UTC(2026, 11, 1, 3, 0);
const Z = "FDSN:XX_ST01_00_H_H_Z";
const N = "FDSN:XX_ST01_00_H_H_N";
const E = "FDSN:XX_ST01_00_H_H_E";

const stages = [
  { kind: "paz", name: "Broadband 120 s", input_units: "M/S", output_units: "V", gain: 754.3, gain_frequency: 1, transfer: "LAPLACE (RADIANS/SECOND)", normalization_factor: 98656.828, normalization_frequency: 1, zeros: [[0, 0], [0, 0]], poles: [[-0.037, 0.037], [-0.037, -0.037], [-222.1, 222.1], [-222.1, -222.1]] },
  { kind: "gain", name: "Datalogger", input_units: "V", output_units: "COUNTS", gain: 1060586, gain_frequency: 1 },
];

let mode: "full" | "sensitivity" | "none" = "full";
const requests: string[] = [];

beforeEach(() => {
  mode = "full";
  requests.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const u = new URL(input, "http://x");
      requests.push(u.pathname);
      const sid = u.searchParams.get("sid") ?? "";
      const comp = sid.slice(-1);
      if (u.pathname.endsWith("/v1/response")) {
        const body = { sid, network: "XX", station: "ST01", location: "00", channel: `HH${comp}`, sample_rate: 100, azimuth_deg: comp === "E" ? 90 : 0, dip_deg: comp === "Z" ? -90 : 0, latitude: -7.54, longitude: 100.44, elevation_m: 1200, sensitivity: mode === "sensitivity" ? { value: 8e8, frequency: 1, input_units: "M/S" } : null, response: mode === "full" ? { input_units: "M/S", sensitivity: 8e8, frequency: 1, stages } : null };
        return new Response(JSON.stringify(body), { status: 200 });
      }
      const start = Date.parse(u.searchParams.get("start")!);
      const end = Date.parse(u.searchParams.get("end")!);
      const n = Math.round((end - start) / 10);
      const w = comp === "Z" ? 0.9 : comp === "N" ? -0.3 : 0.3;
      const samples = Int32Array.from({ length: n }, (_, i) => Math.round(w * 8000 * Math.sin((2 * Math.PI * 6 * i) / 100) * Math.exp(-(((i - n * 0.55) / 150) ** 2)) + 40 * Math.sin(i * 1.9)));
      return new Response(encodeWaveform([{ startMs: start, sampleRate: 100, samples }]), { status: 200 });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const fi: FiSource = { kind: "bands", bands: { lower: [1, 2], upper: [5, 10] }, volcano: "Sample volcano" };

function show(source: FiSource = fi, extra: Partial<Parameters<typeof Workbench>[0]> = {}) {
  const onSid = vi.fn();
  render(
    <Workbench
      client={new WaveClient({ token: () => "t", inline: true })}
      timeZone="UTC"
      channels={[{ sid: Z, label: "ST01 HHZ" }]}
      available={[Z, N, E]}
      sid={Z}
      onSid={onSid}
      range={{ start: T0, end: T0 + 120_000 }}
      signal={[T0 + 60_000, T0 + 72_000]}
      fi={source}
      places={[{ code: "ST02", latitude: -7.5, longitude: 100.5, kind: "station" }, { code: "summit", latitude: -7.54, longitude: 100.45, kind: "summit" }]}
      {...extra}
    />,
  );
  return { onSid };
}

describe("Workbench", () => {
  it("removes the response, shows the unit, and the spectrum's peak and FI from the volcano's bands", async () => {
    show();
    expect(await screen.findByText("Full response")).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/Response removed in \d+ ms/)).toBeTruthy());
    expect(screen.getByText(/Peak .*m\/s/)).toBeTruthy();
    expect((await screen.findAllByText(/^6(\.\d+)? Hz$/)).length).toBeGreaterThan(0);
    expect(screen.getByText(/FI bands 1–2 Hz and 5–10 Hz, from the settings of Sample volcano/)).toBeTruthy();
    expect(screen.getByRole("img", { name: /Amplitude spectrum of ST01 HHZ: peak 6/ })).toBeTruthy();
    expect(requests).toContain("/api/fdsnws/v1/response");
  });

  it("pins a spectrum for comparison and removes it again", async () => {
    show();
    await screen.findAllByText(/^6(\.\d+)? Hz$/);
    fireEvent.click(screen.getByRole("button", { name: "Pin" }));
    const remove = await screen.findByRole("button", { name: /Remove ST01 HHZ/ });
    expect(screen.getByText("Current")).toBeTruthy();
    fireEvent.click(remove);
    await waitFor(() => expect(screen.queryByText("Current")).toBeNull());
  });

  it("warns when there is only a sensitivity, and refuses to convert without any response", async () => {
    mode = "sensitivity";
    show();
    expect(await screen.findByText(/Sensitivity only/)).toBeTruthy();
    cleanup();
    mode = "none";
    show({ kind: "none" });
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText(/No instrument response/)).toBeTruthy();
    const output = screen.getByRole("combobox", { name: "Output" }) as HTMLSelectElement;
    await waitFor(() => expect(output.value).toBe("counts"));
    expect((within(output).getByRole("option", { name: "Velocity" }) as HTMLOptionElement).disabled).toBe(true);
    expect(screen.getByText(/No volcano lists this station/)).toBeTruthy();
  });

  it("shows the hodograms, the polarisation and the back-azimuth map for three components", async () => {
    show();
    fireEvent.click(screen.getByRole("tab", { name: "Particle motion" }));
    expect(await screen.findByRole("img", { name: "Hodogram of Z against N." })).toBeTruthy();
    await waitFor(() => expect(screen.getByText("Rectilinearity").nextElementSibling?.textContent).toMatch(/^(0|1)[.,]\d+$|^1$/));
    expect(screen.getByRole("img", { name: /Map around ST01: back-azimuth \d+° drawn/ })).toBeTruthy();
  });

  it("draws the response with the pre-filter band and lists its stages", async () => {
    show();
    await screen.findByText("Full response");
    fireEvent.click(screen.getByRole("tab", { name: "Response" }));
    expect(screen.getByRole("img", { name: /Amplitude response of ST01 HHZ in counts per m\/s/ })).toBeTruthy();
    expect(screen.getByText("Stage 1: Broadband 120 s")).toBeTruthy();
  });

  it("moves the signal window with the keyboard", async () => {
    show();
    const win = await screen.findByRole("slider", { name: "Signal window" });
    const before = win.getAttribute("aria-valuenow");
    fireEvent.keyDown(win, { key: "ArrowRight" });
    await waitFor(() => expect(screen.getByRole("slider", { name: "Signal window" }).getAttribute("aria-valuenow")).not.toBe(before));
  });

  it("notches the volcano's mains frequency on request and offers resampling", async () => {
    show(fi, { mainsHz: 50 });
    expect(screen.getByText("Mains 50 Hz from the volcano's settings")).toBeTruthy();
    expect((screen.getByRole("textbox", { name: "Notch frequency (Hz)" }) as HTMLInputElement).value).toBe("50");
    fireEvent.click(screen.getByRole("checkbox", { name: "Notch" }));
    const rate = screen.getByRole("combobox", { name: /Rate/ }) as HTMLSelectElement;
    expect(within(rate).getByRole("option", { name: "Resample to 25 Hz" })).toBeTruthy();
    fireEvent.change(rate, { target: { value: "25" } });
    await waitFor(() => expect(screen.getByText(/Peak .*m\/s/)).toBeTruthy());
  });

  it("draws the detector's STA/LTA with its settings and trigger lines", async () => {
    show(fi, { detector: { band: [1, 15], staS: 0.5, ltaS: 5, triggerOn: 3, triggerOff: 1.5 } });
    fireEvent.click(screen.getByRole("tab", { name: "STA/LTA" }));
    expect(screen.getByText(/1–15 Hz · STA 0.5 s · LTA 5 s · on 3 \/ off 1.5/)).toBeTruthy();
    expect(screen.getByText(/the volcano's detector settings/)).toBeTruthy();
    expect(await screen.findByRole("img", { name: /STA\/LTA of ST01 HHZ: \d+ trigger/ })).toBeTruthy();
    expect(await screen.findByText(/^Triggered /)).toBeTruthy();
  });

  it("stacks channels aligned on their picks", async () => {
    show(fi, { channels: [{ sid: Z, label: "ST01 HHZ" }, { sid: N, label: "ST01 HHN" }], picks: [{ sid: Z, phase: "P", time: T0 + 66_000 }, { sid: N, phase: "P", time: T0 + 66_000 }] });
    fireEvent.click(screen.getByRole("tab", { name: "Stack" }));
    expect(screen.getByText("Channels (2)")).toBeTruthy();
    expect(await screen.findByText("2 channels")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: /ST01 HHN/ }));
    expect(await screen.findByText("Choose at least two channels to stack.")).toBeTruthy();
  });
});

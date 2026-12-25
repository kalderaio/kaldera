import { writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { removeResponse } from "./deconvolve";
import type { ChannelResponse } from "./response";

const channel = {
  sid: "FDSN:XX_ST01_00_H_H_Z",
  sensitivity: null,
  response: {
    input_units: "M/S",
    sensitivity: 8e8,
    frequency: 1,
    stages: [
      { kind: "paz", input_units: "M/S", output_units: "V", gain: 754.3, gain_frequency: 1, transfer: "LAPLACE (RADIANS/SECOND)", normalization_factor: 98656.828, normalization_frequency: 1, zeros: [[0, 0], [0, 0]], poles: [[-0.037, 0.037], [-0.037, -0.037], [-222.1, 222.1], [-222.1, -222.1]] },
      { kind: "gain", input_units: "V", output_units: "COUNTS", gain: 8e8 / 754.3, gain_frequency: 1 },
    ],
  },
} as unknown as ChannelResponse;

// One hour at 100 Hz, the budget the workbench promises (about 300 ms).
const hour = Float32Array.from({ length: 360_000 }, (_, i) => Math.sin(i / 10) * 1000 + ((i * 7919) % 200) - 100);
const opts = { preFilter: [0.01, 0.02, 40, 45] as [number, number, number, number], waterLevel: 60 };

// WAVECHARTS_BENCH=<file> npx vitest run deconvolve.bench: the median of ten runs per output, written to <file>.
it.runIf(!!process.env.WAVECHARTS_BENCH)("removes the response of 1 h at 100 Hz within budget", () => {
  const out: Record<string, number> = {};
  for (const output of ["velocity", "displacement", "wood-anderson"] as const) {
    const ms: number[] = [];
    for (let k = 0; k < 11; k++) {
      const t = performance.now();
      removeResponse(hour, 100, channel, { output, ...opts });
      if (k > 0) ms.push(performance.now() - t);
    }
    out[output] = ms.sort((a, b) => a - b)[5]!;
  }
  writeFileSync(process.env.WAVECHARTS_BENCH!, JSON.stringify(out));
  expect(Math.max(...Object.values(out))).toBeLessThan(300);
});

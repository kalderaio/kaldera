import { afterEach, beforeEach, expect, it } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { StreamInfo } from "@openkaldera/sdk";
import { useChannels, usePickerSettings } from "./settings";

const stream = (station: string) => ({ sid: `XX.${station}..HHZ`, network: "XX", station, location: "", channel: "HHZ", kind: "waveform", sample_rate: 100 }) as unknown as StreamInfo;
const streams = [stream("AAA"), stream("BBB")];
const volcano = (id: string, channel: number, keys: string[]) => ({ id, stations: [keys[channel]!] });

beforeEach(() => localStorage.clear());
afterEach(cleanup);

it("starts on a volcano's own stations, and leaves channels chosen on another volcano behind", () => {
  const { result, rerender } = renderHook(
    ({ id }: { id: number }) => {
      const s = usePickerSettings();
      const all = useChannels(streams, s.settings, null, s.setSettings).channels.map((c) => c.stationKey);
      return { ...s, view: useChannels(streams, s.settings, volcano(`v${id}`, id, all), s.setSettings) };
    },
    { initialProps: { id: 0 } },
  );
  expect(result.current.view.heliChannel?.sid).toBe(streams[0]!.sid);
  expect(result.current.view.seisSids).toEqual([streams[0]!.sid]);

  // A channel from elsewhere may be added by choice.
  act(() => result.current.setSettings({ seisSids: streams.map((s) => s.sid) }));
  expect(result.current.view.seisSids).toHaveLength(2);

  rerender({ id: 1 });
  expect(result.current.view.heliChannel?.sid).toBe(streams[1]!.sid);
  expect(result.current.view.seisSids).toEqual([streams[1]!.sid]);
  expect(result.current.settings.volcano).toBe("v1");
});

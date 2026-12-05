import { expect, test } from "bun:test";
import { asGuiExe, subsystemOf } from "../../../scripts/windows-brand.ts";

test("the GUI copy differs from the console exe only in the subsystem field", () => {
  const exe = new Uint8Array(512);
  const v = new DataView(exe.buffer);
  v.setUint32(0x3c, 128, true);
  v.setUint32(128, 0x4550, true);
  v.setUint16(128 + 24 + 68, 3, true);
  exe.set([1, 2, 3, 4], 300);
  const gui = asGuiExe(exe);
  expect(subsystemOf(exe)).toBe(3);
  expect(subsystemOf(gui)).toBe(2);
  const diff = gui.reduce((n, b, i) => n + (b !== exe[i] ? 1 : 0), 0);
  expect(diff).toBe(1);
  expect(() => asGuiExe(new Uint8Array(512))).toThrow();
});

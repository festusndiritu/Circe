import * as ResEdit from "resedit";

/** Replace the icon and version details of a Windows executable. */
export function brandWindowsBase(exe: Uint8Array, ico: Uint8Array, version: string): Uint8Array {
  const pe = ResEdit.NtExecutable.from(exe, { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(pe);
  const originalSize = resourceSize(pe);

  const group = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries)[0];
  const images = ResEdit.Data.IconFile.from(ico).icons.map((i) => i.data);
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, group?.id ?? 1, group?.lang ?? 1033, images);

  const info = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0];
  if (info) {
    const [major = 0, minor = 0, patch = 0] = version.split(".").map(Number);
    const language = info.getAllLanguagesForStringValues()[0] ?? { lang: 1033, codepage: 1200 };
    info.setFileVersion(major, minor, patch, 0, language.lang);
    info.setProductVersion(major, minor, patch, 0, language.lang);
    info.setStringValues(language, {
      ProductName: "Circe",
      FileDescription: "Circe",
      CompanyName: "Mizzenmast Technologies",
      InternalName: "circe",
      OriginalFilename: "circe.exe",
      LegalCopyright: "Mizzenmast Technologies. Includes Bun: https://bun.com/docs/project/licensing",
    });
    info.outputToResourceEntries(res.entries);
  }

  // Our icon is much smaller than Bun's, but the resource section keeps its size on disk. Bun places its own
  // section after that on-disk size, so a shorter section in memory would leave a hole, and Windows refuses to
  // load such a file ("This app can't run on your PC"). Pad the resources back to their original size.
  const probe = ResEdit.NtExecutable.from(exe, { ignoreCert: true });
  res.outputResource(probe);
  const shortfall = originalSize - resourceSize(probe);
  if (shortfall > 0) res.entries.push({ type: 10 /* RCDATA */, id: "CIRCE_PADDING", lang: 1033, codepage: 0, bin: new ArrayBuffer(shortfall) });

  res.outputResource(pe);
  const out = new Uint8Array(pe.generate());
  assertLoadable(out);
  return out;
}

function resourceSize(pe: ResEdit.NtExecutable): number {
  const section = pe.getAllSections().find((s) => s.info.name === ".rsrc");
  if (!section) throw new Error("the Windows runtime has no resource section");
  return section.info.virtualSize;
}

/** Windows only loads an image whose sections follow each other in memory without holes or overlaps. */
export function assertLoadable(exe: Uint8Array): void {
  const view = new DataView(exe.buffer, exe.byteOffset, exe.byteLength);
  const pe = view.getUint32(0x3c, true);
  if (view.getUint32(pe, true) !== 0x4550) throw new Error("not a Windows executable");
  const count = view.getUint16(pe + 6, true);
  const optional = pe + 24;
  const alignment = view.getUint32(optional + 32, true);
  const imageSize = view.getUint32(optional + 56, true);
  const table = optional + view.getUint16(pe + 20, true);
  const align = (n: number) => Math.ceil(n / alignment) * alignment;
  let next: number | undefined;
  for (let i = 0; i < count; i++) {
    const at = table + i * 40;
    const size = view.getUint32(at + 8, true);
    const address = view.getUint32(at + 12, true);
    const rawSize = view.getUint32(at + 16, true);
    const rawStart = view.getUint32(at + 20, true);
    if (next !== undefined && address !== next) throw new Error(`section ${i + 1} starts at 0x${address.toString(16)}, expected 0x${next.toString(16)}`);
    if (rawStart + rawSize > exe.byteLength) throw new Error(`section ${i + 1} runs past the end of the file`);
    next = align(address + (size || rawSize));
  }
  if (next !== imageSize) throw new Error("the image size does not match the sections");
}

/**
 * A copy of the exe that Windows starts without a console window (the "GUI" subsystem). Only the two-byte
 * subsystem field in the header changes; the program Bun appended after the image is untouched.
 */
export function asGuiExe(exe: Uint8Array): Uint8Array {
  const out = new Uint8Array(exe);
  const view = new DataView(out.buffer);
  const pe = view.getUint32(0x3c, true);
  if (view.getUint32(pe, true) !== 0x4550) throw new Error("not a Windows executable");
  view.setUint16(pe + 24 + 68, 2 /* IMAGE_SUBSYSTEM_WINDOWS_GUI */, true);
  return out;
}

export const subsystemOf = (exe: Uint8Array): number => {
  const view = new DataView(exe.buffer, exe.byteOffset, exe.byteLength);
  return view.getUint16(view.getUint32(0x3c, true) + 24 + 68, true);
};
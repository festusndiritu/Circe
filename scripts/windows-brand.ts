import * as ResEdit from "resedit";

/** Replace the icon and version details of a Windows executable. */
export function brandWindowsBase(exe: Uint8Array, ico: Uint8Array, version: string): Uint8Array {
  const pe = ResEdit.NtExecutable.from(exe, { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(pe);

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

  res.outputResource(pe);
  return new Uint8Array(pe.generate());
}

/** Short id that is safe inside an image tag: lowercase letters and digits, starts with a letter. */
export function newId(prefix = "d"): string {
  const rand = crypto.getRandomValues(new Uint8Array(4));
  const r = [...rand].map((b) => b.toString(36).padStart(2, "0")).join("").slice(0, 6);
  return `${prefix}${Date.now().toString(36)}${r}`;
}

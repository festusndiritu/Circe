// Runs before first paint (the server's CSP forbids inline scripts) so dark mode never flashes.
// localStorage.theme is "dark", "light" or absent (follow the system).
(() => {
  const media = matchMedia("(prefers-color-scheme: dark)");
  const apply = () => {
    let t;
    try { t = localStorage.theme; } catch {}
    document.documentElement.classList.toggle("dark", t === "dark" || (t !== "light" && media.matches));
  };
  apply();
  media.addEventListener("change", apply);
  addEventListener("storage", apply);
  addEventListener("reploy:theme", apply);
})();

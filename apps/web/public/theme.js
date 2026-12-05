// Runs before first paint (the server's CSP forbids inline scripts) so dark mode never flashes.
// localStorage.theme is "dark", "light" or absent (follow the system).
(() => {
  const media = matchMedia("(prefers-color-scheme: dark)");
  const apply = () => {
    let t;
    try { t = localStorage.theme; } catch {}
    const dark = t === "dark" || (t !== "light" && media.matches);
    document.documentElement.classList.toggle("dark", dark);
    // Colours the title bar of the installed app to match the page.
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#09090b" : "#ffffff");
  };
  apply();
  media.addEventListener("change", apply);
  addEventListener("storage", apply);
  addEventListener("circe:theme", apply);
})();

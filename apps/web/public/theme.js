// Runs before first paint (the server's CSP forbids inline scripts) so dark mode never flashes.
document.documentElement.classList.toggle("dark", (localStorage.theme ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")) === "dark");

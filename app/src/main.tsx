import { invoke } from "@tauri-apps/api/core";

// Ask the host before importing modules that create desktop windows or tray UI.
async function boot() {
  const environment = await invoke<{ platform: string }>("runtime_environment");
  document.documentElement.dataset.platform = environment.platform;
  if (environment.platform === "ios") {
    await import("./mobile/main");
  } else {
    await import("./desktop");
  }
}
void boot().catch(() => {
  const root = document.getElementById("root");
  if (root) root.textContent = "Photos for Proton could not start. Please reopen the app.";
});

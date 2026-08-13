export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const [
    { applyHttpProxySettings, configureHttpDispatcher },
    { getAgentDir, SettingsManager },
  ] = await Promise.all([
    import("@/lib/http-dispatcher"),
    import("@earendil-works/pi-coding-agent"),
  ]);
  const settingsManager = SettingsManager.create(process.cwd(), getAgentDir(), {
    projectTrusted: false,
  });

  applyHttpProxySettings(settingsManager.getGlobalSettings().httpProxy);
  configureHttpDispatcher(settingsManager.getHttpIdleTimeoutMs());
}

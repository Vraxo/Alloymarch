/**
 * Build-time hosting configuration.
 *
 * The normal dev/production server serves the client and match server from the
 * same origin. A static host such as GitHub Pages has no Node backend, so the
 * Pages build sets VITE_STATIC_HOST and hides online play unless a remote
 * authoritative server is supplied through VITE_SERVER_URL.
 */

export interface BuildEnvironment {
  [key: string]: unknown;
}

export interface RuntimeConfig {
  staticHost: boolean;
  serverUrl: string;
  onlineEnabled: boolean;
  healthUrl: string;
  websocketUrl: string | undefined;
}

export function websocketUrlFor(serverUrl: string): string | undefined {
  try {
    const url = new URL(serverUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.pathname = `${url.pathname.replace(/\/+$/, "")}/ws`;
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return undefined;
  }
}

export function readRuntimeConfig(env: BuildEnvironment = import.meta.env): RuntimeConfig {
  const staticHost = env.VITE_STATIC_HOST === "true";
  const rawServer = typeof env.VITE_SERVER_URL === "string" ? env.VITE_SERVER_URL.trim() : "";
  const serverUrl = rawServer.replace(/\/+$/, "");
  const websocketUrl = serverUrl ? websocketUrlFor(serverUrl) : undefined;
  // A malformed remote URL should disable online play rather than constructing
  // a WebSocket endpoint that cannot work.
  const onlineEnabled = websocketUrl !== undefined || (!serverUrl && !staticHost);
  return {
    staticHost,
    serverUrl,
    onlineEnabled,
    healthUrl: serverUrl ? `${serverUrl}/api/health` : "/api/health",
    websocketUrl
  };
}

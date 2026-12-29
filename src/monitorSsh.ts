import { invoke } from "@tauri-apps/api/core";
import type { Host } from "./types";

export async function openMonitorSsh(host: Host): Promise<string> {
  const result = await invoke<string | { sessionId: string }>("ssh_connect", {
    params: {
      host: host.host,
      port: host.port,
      username: host.username,
      authType: host.authentication.type,
      password: host.authentication.password || undefined,
      rows: 24,
      cols: 80,
      heartbeat: host.options.heartbeatInterval || undefined,
      env: host.options.env || undefined,
      encoding: host.options.encoding || undefined,
      proxyType: host.proxy.type !== "NO" ? host.proxy.type : undefined,
      proxyHost: host.proxy.host || undefined,
      proxyPort: host.proxy.port || undefined,
      proxyUser: host.proxy.username || undefined,
      proxyPass: host.proxy.password || undefined,
      jumpHostIds: host.options.jumpHosts.length ? host.options.jumpHosts : undefined,
      tunnelings: host.tunnelings.length ? host.tunnelings : undefined,
    },
  });
  return typeof result === "string" ? result : result.sessionId;
}

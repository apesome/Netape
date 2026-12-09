// Documentation fixture only. Not imported by the production entry point.
// No real credentials, network sessions, files, or AI requests are used.
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";

const params = new URLSearchParams(location.search);
const lang = params.get("lang") ?? "en";
const layout = params.get("layout");
const locale = ({
  zh_CN: { production:"生产环境", development:"开发环境", web:"Web 服务器", api:"API 服务器", database:"数据库", staging:"预发布", sandbox:"沙盒", build:"构建节点", runbook:"部署手册", release:"发布核对清单", note:"检查服务健康状态，再逐步部署。", tunnel:"浏览器 SOCKS5" },
  en: { production:"Production", development:"Development", web:"Web server", api:"API server", database:"Database", staging:"Staging", sandbox:"Sandbox", build:"Build runner", runbook:"Deployment runbook", release:"Release checklist", note:"Check service health before a staged rollout.", tunnel:"Browser SOCKS5" },
  de: { production:"Produktion", development:"Entwicklung", web:"Webserver", api:"API-Server", database:"Datenbank", staging:"Testumgebung", sandbox:"Sandbox", build:"Build-Runner", runbook:"Bereitstellungshandbuch", release:"Release-Checkliste", note:"Vor der schrittweisen Bereitstellung den Dienststatus prüfen.", tunnel:"SOCKS5 für den Browser" },
  ja: { production:"本番環境", development:"開発環境", web:"Web サーバー", api:"API サーバー", database:"データベース", staging:"ステージング", sandbox:"サンドボックス", build:"ビルドランナー", runbook:"デプロイ手順", release:"リリースチェックリスト", note:"段階的に展開する前にサービスの状態を確認します。", tunnel:"ブラウザー用 SOCKS5" },
} as const)[lang as "zh_CN" | "en" | "de" | "ja"]!;
const settings: Record<string, string> = {
  "Setting.Appearance.language": lang, "Setting.Appearance.layout": layout === "Grid" || layout === "Fence" ? layout : "Screen",
  "Setting.Appearance.theme": "Dark", "Setting.Terminal.fontSize": "14",
  "tree.expanded": JSON.stringify(["__root__", "production", "development"]),
  "terminal.recentHosts": JSON.stringify(["web", "api", "staging"]),
};
const makeHost = (id: string, name: string, host: string, parentId = "0", protocol = "SSH") => ({
  id, name, host, parentId: parentId || "0", protocol, port: protocol === "SSH" ? 22 : 0, username: "demo",
  remark: "Documentation demo", authentication: { type: "Password", password: "" },
  proxy: { type: "NO", host: "", port: 0, authenticationType: "No", username: "", password: "" },
  options: { encoding: "UTF-8", heartbeatInterval: 30, tags: [], extras: {}, startupCommand: "", env: "", jumpHosts: [], sftpDefaultDirectory: "", },
  tunnelings: [], sort: 0, ownerId: "", creatorId: "", ownerType: "", deleted: false, createDate: 0, updateDate: 0,
});
const hosts = [
  makeHost("production", locale.production, "", "", "Folder"),
  { ...makeHost("web", locale.web, "web.example.com", "production"), tunnelings: [
    { name: locale.tunnel, type: "Dynamic", sourceHost: "127.0.0.1", sourcePort: 1080, destinationHost: "", destinationPort: 0 },
    { name: "HTTP", type: "Local", sourceHost: "127.0.0.1", sourcePort: 8080, destinationHost: "app.example.com", destinationPort: 80 },
  ] },
  makeHost("api", locale.api, "api.example.com", "production"),
  makeHost("database", locale.database, "db.example.com", "production"),
  makeHost("development", locale.development, "", "", "Folder"),
  makeHost("staging", locale.staging, "staging.example.com", "development"),
  makeHost("sandbox", locale.sandbox, "sandbox.example.com", "development"),
  makeHost("build", locale.build, "ci.example.com", "development"),
];
if (layout === "Grid") {
  const roles = [
    ["edge", "Edge proxy", "边缘代理", "Edge-Proxy", "エッジプロキシ"],
    ["cache", "Cache", "缓存", "Cache", "キャッシュ"],
    ["queue", "Message queue", "消息队列", "Nachrichtenwarteschlange", "メッセージキュー"],
    ["worker", "Background worker", "后台任务", "Worker", "バックグラウンド処理"],
    ["metrics", "Metrics", "指标采集", "Metriken", "メトリクス"],
    ["logs", "Log collector", "日志采集", "Logsammler", "ログ収集"],
    ["backup", "Backup", "备份节点", "Backup", "バックアップ"],
    ["storage", "Object storage", "对象存储", "Objektspeicher", "オブジェクトストレージ"],
    ["bastion", "Bastion", "堡垒机", "Bastion", "踏み台サーバー"],
  ];
  const labelIndex = ({ en: 1, zh_CN: 2, de: 3, ja: 4 } as Record<string, number>)[lang] ?? 1;
  for (const role of roles) {
    const id = role[0];
    hosts.push(makeHost(id, role[labelIndex], id + ".example.com", "production"));
  }
}
const profile = { id: "demo", name: "DeepSeek", baseUrl: "https://api.deepseek.com", model: "deepseek-chat", hasKey: true, providerId: "deepseek", editionId: "global", protocol: "openai" };
const plugins = [
  { id: "ftp", name: "FTP", version: "1.1.0", kind: "transfer", protocol: "FTP", author: "apesome", description: "FTP file transfer", installed: true, installedVersion: "1.1.0" },
  { id: "smb", name: "SMB", version: "1.0.0", kind: "transfer", protocol: "SMB", author: "apesome", description: "Windows file sharing", installed: false },
];
let demoInstall: any = null;
let demoCancel = false;
const files = (path: string) => [
  ["config", true, 0], ["releases", true, 0], ["logs", true, 0],
  ["README.md", false, 2840], ["compose.yaml", false, 1260],
  ["app.conf", false, 864], ["backup-2026-11.tar.gz", false, 24861824],
].map(([name, dir, size]) => ({ name, path: `${path}/${name}`, isDir: dir, isFile: !dir, isSymlink: false, size, modified: 1795132800000, permissions: dir ? "drwxr-xr-x" : "-rw-r--r--", owner: "demo" }));
const transcript = [
  "\x1b[1;32mdemo@web\x1b[0m:\x1b[1;34m~/services\x1b[0m$ systemctl status netape-demo --no-pager",
  "\x1b[32m●\x1b[0m netape-demo.service - Demo application",
  "     Loaded: loaded (/etc/systemd/system/netape-demo.service; enabled)",
  "     Active: \x1b[32mactive (running)\x1b[0m since Fri 2026-11-20 09:00:00 CST",
  "   Main PID: 2481 (demo-server)", "      Tasks: 8 (limit: 4096)",
  "     Memory: 48.2M", "        CPU: 1.245s", "",
  "Nov 20 09:00:00 web demo-server[2481]: \x1b[32mINFO\x1b[0m Starting application",
  "Nov 20 09:00:00 web demo-server[2481]: \x1b[32mINFO\x1b[0m Listening on 127.0.0.1:8080",
  "Nov 20 09:00:01 web demo-server[2481]: \x1b[32mINFO\x1b[0m Health check passed",
  "", "\x1b[1;32mdemo@web\x1b[0m:\x1b[1;34m~/services\x1b[0m$ curl -s http://localhost:8080/health",
  '{"status":"ok","version":"1.4.2","uptime":"2h 18m"}', "",
  "\x1b[1;32mdemo@web\x1b[0m:\x1b[1;34m~/services\x1b[0m$ ",
].join("\r\n");
let outputSent = false;
mockWindows("main");
mockIPC(async (cmd, args: any = {}) => {
  if (cmd === "settings_get") return settings[args.key] ?? null;
  if (cmd === "settings_set") { settings[args.key] = args.value; return; }
  if (cmd === "host_list") return hosts;
  if (cmd === "plugins_list") return plugins.filter(p => p.installed);
  if (cmd === "plugins_marketplace") return {
    entries: plugins.map(p => ({...p, source: "online", compatible: true, updateAvailable: false})),
    target: "x86_64-pc-windows-gnu", fromCache: new URLSearchParams(location.search).get("market") === "offline",
    warning: new URLSearchParams(location.search).get("market") === "offline" ? "Documentation fixture: simulated offline catalog" : null,
    activeInstall: demoInstall,
  };
  if (cmd === "plugins_install_status") return demoInstall;
  if (cmd === "plugins_cancel_install") { demoCancel = true; return; }
  if (cmd === "plugins_uninstall") { const item = plugins.find(p => p.id === args.id); if (item) item.installed = false; return; }
  if (cmd === "plugins_install_market") {
    demoCancel = false;
    try {
      for (const received of [0, 25, 50, 75, 100]) {
        demoInstall = {id:args.id, requestId:args.requestId, phase:"downloading", received, total:100};
        await emit("plugins://install-progress", demoInstall);
        await new Promise(resolve => setTimeout(resolve, 350));
        if (demoCancel) throw "Plugin installation cancelled";
      }
      const item = plugins.find(p => p.id === args.id);
      if (item) item.installed = true;
      return item;
    } finally { demoInstall = null; }
  }
  if (cmd === "ai_config_get") return { profiles: [profile], activeProfile: "demo", systemPrompt: "", maxTokens: 4096, timeoutSecs: 60, contextLines: 100, attachOutput: false, attachHost: true, permission: "paste", saveHistory: true };
  if (cmd === "ai_catalog_cached" || cmd === "ai_catalog_refresh") return { models: ["deepseek-chat", "deepseek-reasoner"], source: "live", fetchedAt: Date.now() };
  if (cmd === "ai_history_list") return [];
  if (cmd === "ai_usage_get") return { success: true, data: { quotas: [{ percentage: 0, resetAt: 0, balance: 12.80, balanceUnit: "CNY" }] } };
  if (cmd === "ai_chat") {
    const text = lang === "zh_CN"
      ? "服务当前运行正常。\n\n- **状态**：active (running)，已通过健康检查。\n- **资源**：内存 48.2 MB，8 个任务。\n- **监听**：127.0.0.1:8080，仅本机可访问。\n\n可使用下面的命令继续查看最近日志：\n\n```bash\njournalctl -u netape-demo -n 50 --no-pager\n```"
      : "The service is running normally.\n\n- **Status**: active (running), with a passing health check.\n- **Resources**: 48.2 MB of memory and 8 tasks.\n- **Listener**: 127.0.0.1:8080, accessible locally.\n\nInspect recent service logs with:\n\n```bash\njournalctl -u netape-demo -n 50 --no-pager\n```";
    args.onEvent.onmessage({ type: "delta", text });
    args.onEvent.onmessage({ type: "usage", input_tokens: 642, output_tokens: 136 });
    args.onEvent.onmessage({ type: "done" }); return;
  }
  if (cmd === "ssh_connect") return { sessionId: "demo-session", tunnelFailures: [] };
  if (cmd === "ssh_get_cwd") return "/home/demo/services";
  if (cmd === "ssh_resize" && !outputSent) {
    outputSent = true;
    setTimeout(() => void emit("ssh://output/demo-session", btoa(String.fromCharCode(...new TextEncoder().encode(transcript)))), 120);
  }
  if (cmd === "sftp_open_host") return { sftp_id: "demo-sftp", home_dir: "/home/demo/services" };
  if (cmd === "sftp_open") return "demo-sftp";
  if (cmd === "local_home_dir") return "C:/Users/demo/Projects";
  if (cmd === "local_list_drives") return ["C:/"];
  if (cmd === "local_list_dir" || cmd === "sftp_list_dir") return files(args.path);
  if (cmd === "ssh_disk_stats") return [{ mount:"/", used:28, total:100, pct:28 }, { mount:"/srv", used:72, total:250, pct:29 }];
  if (cmd === "ssh_server_stats") return {
    cpuCores: 4, cpuTotal: 0, cpuIdle: 0, cpuPct: 24, cpuPerCore: [],
    memTotal: 8589934592, memFree: 4353687552, memBuffers: 50331648, memCached: 1107296256,
    swapTotal: 2147483648, swapFree: 2147483648,
    netIfaces: [{ name:"eth0", rx:10485760, tx:5242880 }], topProcs: [
      { pid:"2481", memPct:9.8, cmd:"demo-server" }, { pid:"3104", memPct:5.1, cmd:"postgres" }, { pid:"1502", memPct:2.3, cmd:"nginx" },
    ], ts: Date.now(),
  };
  if (cmd === "ssh_process_list") return [
    { pid:"2481", user:"demo", cpu:24.3, mem:9.8, cmd:"demo-server" },
    { pid:"3104", user:"postgres", cpu:10.2, mem:5.1, cmd:"postgres" },
    { pid:"1502", user:"www-data", cpu:4.6, mem:2.3, cmd:"nginx" },
  ].map(row => ({ ...row, stat:"S", rss:38000, vsz:176000, ppid:"1", elapsed:"02:18:13" }));
  if (cmd === "note_list") return [locale.runbook, locale.release].map((name, i) => ({
    id: String(i + 1), name, parentId: null, isFolder: false, group: "", sort: i, createDate: 0, updateDate: 0,
    content: `<h2>${name}</h2><p>${locale.note}</p><pre><code>systemctl status netape-demo --no-pager</code></pre>`,
  }));
  if (cmd === "key_list") return ["demo-ed25519", "demo-rsa"].map((name, i) => ({
    id: String(i + 1), name, keyType: i ? "RSA" : "ED25519", length: i ? 3072 : 256, remark: "", publicKey: "", privateKey: "", sort: i, updateDate: 1795132800000,
  }));
  if (cmd === "highlight_list") return ["ERROR", "WARN", "INFO"].map((keyword, i) => ({
    id: String(i + 1), keyword, textColor: ["#f38ba8", "#f9e2af", "#a6e3a1"][i], bgColor: "", description: "",
    enabled: true, regex: false, matchCase: true, bold: true, sort: i, createDate: 0, updateDate: 0,
  }));
  if (["highlight_list", "key_list", "note_list", "terminal_list_shells", "shell_list", "system_fonts", "discover_shells"].includes(cmd)) return [];
  if (cmd === "plugin:app|version") return "1.0.0";
  if (cmd === "plugin:window|is_maximized" || cmd === "plugin:window|is_fullscreen") return false;
  if (cmd === "plugin:window|inner_size") return { width: 1440, height: 900 };
  if (cmd === "plugin:window|scale_factor") return 1;
  if (cmd === "get_file_icon") throw new Error("Use bundled file icons in the documentation demo");
  return null;
}, { shouldMockEvents: true });
// Mock a reachable repository and an already installed stable app release.
const nativeFetch = window.fetch.bind(window);
window.fetch = (input, init) => {
  if (!String(input).startsWith("https://api.github.com/")) return nativeFetch(input, init);
  const tag = new URLSearchParams(location.search).get("latest") ?? "v1.0.0";
  const payload = String(input).endsWith("/releases/latest") ? { tag_name: tag } : {};
  return Promise.resolve(Response.json(payload));
};
await import("../../src/main");

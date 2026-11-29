# 功能截图 / Feature screenshots

每份 README 使用对应语言目录中的截图：`en/`、`zh_CN/`、`de/`、`ja/`。截图来自应用界面，连接和数据由浏览器中的演示程序模拟。

| 文件 | 内容 |
| --- | --- |
| `overview.png` | 经典布局首页 |
| `home-split.png` | 左右布局首页 |
| `home-grid.png` | 网格布局首页 |
| `home-grid-group.png` | 网格布局中的分组详情 |
| `terminal-ai.png` | SSH 终端、上下文共享、AI 命令建议、模型与余额布局 |
| `transfer.png` | 本地与远程 SFTP 双栏目录 |
| `about.png` | 关于页、当前版本与检查更新 |
| `plugins.png` | 在线插件来源、版本、安装与本地安装入口；目录与下载均为模拟数据 |
| `tunnels.png` | SOCKS5 动态代理和 SSH 本地端口转发 |
| `monitor.png` | 服务器资源和进程监控 |
| `notes.png` | 终端旁的富文本笔记 |
| `keys.png` | SSH 密钥管理 |
| `highlight.png` | 终端关键词高亮规则 |

## 复现

```bash
npm ci
npm run dev -- --host 127.0.0.1
```

可在 ego-browser 中运行 `capture.mjs` 重新采集四套截图。将下面命令中的文件 URL 换成实际仓库路径：

```powershell
ego-browser nodejs -e "await import('file:///D:/Project/myself/Netape/docs/screenshots/capture.mjs')"
```

在开发浏览器中打开：

- 中文：`http://127.0.0.1:1420/docs/screenshots/demo.html?lang=zh_CN`
- 英文：`http://127.0.0.1:1420/docs/screenshots/demo.html?lang=en`
- 德文：`http://127.0.0.1:1420/docs/screenshots/demo.html?lang=de`
- 日文：`http://127.0.0.1:1420/docs/screenshots/demo.html?lang=ja`

插件市场演示：打开「设置 → 插件」。安装 SMB 可查看模拟进度并取消；追加 `&market=offline` 可查看已验证缓存与在线目录不可用提示。此演示不访问真实插件服务，也不运行下载的程序。

演示固定应用区域为 1440 × 1080；通过应用自身设置切换布局即可拍摄主机列表或网格。打开 Web server 进入模拟终端，展开 AI 助手，输入问题、附带最近输出并发送；通过顶部传输按钮打开双栏文件浏览。设置页与隧道页截图保留完整工作区和对话框。

演示使用 `example.com` 下的示例域名、`demo` 用户、虚构文件和预设 AI 回复。SSH、文件系统、余额、AI 请求和 GitHub 版本查询均在本地模拟。添加 `&latest=v1.1.0` 可预览新版本提醒。

`demo.html` / `demo.ts` 仅由 Vite 开发服务器加载，生产入口 `index.html` 不引用它们，也不进入桌面前端构建。更新截图时请保持这条隔离边界，勿添加真实地址、密钥、聊天记录或私有文件。

## English

These are captures of the actual app UI with deterministic documentation fixtures, not live desktop integration tests. Start Vite and open the demo URL above. The fixture uses fictional hosts, filesystem entries, balance values and AI replies, with no real credentials or external sessions. Production builds do not import the fixture. Crop the application area (or the complete settings dialog) and inspect each image before replacing a README asset.

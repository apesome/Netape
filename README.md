<p align="center"><img src="public/icons/128x128.png" width="80" alt="Netape"></p>
<h1 align="center">Netape</h1>
<p align="center">Your terminal, files, and AI assistant in one desktop workspace.</p>
<p align="center"><a href="README.zh-CN.md">简体中文</a> · <strong>English</strong> · <a href="README.de.md">Deutsch</a> · <a href="README.ja.md">日本語</a></p>
<p align="center"><a href="https://github.com/apesome/Netape/releases">Releases</a> · <a href="https://github.com/apesome/Netape/issues">Report an issue</a> · <a href="docs/plugin-distribution.md">Plugin distribution</a></p>

**Netape** is a terminal and SSH client by [apesome](https://github.com/apesome). Connect to servers, manage files, and work through terminal output with an AI assistant without leaving your session.

Netape is under active development. Windows, macOS, and Linux are target platforms; installers and supported architectures depend on the release. Check [Releases](https://github.com/apesome/Netape/releases) for published packages, or build from source.

| Platform | Architecture | Package |
| --- | --- | --- |
| Windows | x64 | EXE / MSI (when available) |
| macOS | Intel x64 / Apple Silicon ARM64 | DMG |
| Linux | x64 / ARM64 | DEB / AppImage |

Download from [the latest release](https://github.com/apesome/Netape/releases/latest); choose the architecture matching your computer. Linux x64 targets Ubuntu 22.04+, ARM64 targets Ubuntu 24.04+; WebKitGTK 4.1 is required. Check the release for macOS Developer ID signing and notarization status. Each download has a SHA-256 checksum; macOS/Linux packages also include a source commit manifest. Native builds are checked in CI; interactive desktop behavior still needs testing on each system.

## Features

| Area | What you can do |
| --- | --- |
| Terminals | Local shells, SSH and Telnet sessions in tabs; WSL on Windows |
| Connections | Host groups, search, tree/grid layouts, proxies, jump hosts and SSH tunnels |
| File transfer | Built-in SFTP with local and remote panes and a transfer queue. Plugins add FTP, SMB, S3 and WebDAV. |
| AI assistant | OpenAI- or Anthropic-compatible services, model selection, shared terminal context, conversation history and command suggestions |
| Everyday tools | Rich-text notes, SSH key management, keyword highlighting and server information |
| Personalization | Light/dark themes, multiple layouts, Chinese, English, German and Japanese interface options |

WSL is available on Windows. AI requires your own configured service. Balance and quota queries depend on the provider; some services do not offer them. Parts of the AI interface fall back to English outside Chinese.

## Screenshots

These captures use the real application UI with fictional hosts and files. SSH output, AI responses and balance values are simulated for documentation; no live account or private infrastructure is shown. See [how to reproduce them](docs/screenshots/README.md).

### Classic home

![Classic home](docs/screenshots/en/overview.png)

*Organize development and production connections in host groups.*

### Split home

![Split home](docs/screenshots/en/home-split.png)

### Grid home

![Grid home](docs/screenshots/en/home-grid.png)

### Inside a grid folder

![Inside a grid folder](docs/screenshots/en/home-grid-group.png)

![Terminal with the AI assistant](docs/screenshots/en/terminal-ai.png)

*Share terminal context, understand output and review suggested commands.*

![Side-by-side file transfer](docs/screenshots/en/transfer.png)

*Browse local files and remote SFTP directories in one workspace.*

![Netape About page](docs/screenshots/en/about.png)

*Installed version, author and project links in Settings → About.*

![Plugin marketplace](docs/screenshots/en/plugins.png)

*Browse available plugins, inspect versions and install compatible packages.*

### SSH tunnels and SOCKS5

![SSH tunnels and SOCKS5](docs/screenshots/en/tunnels.png)

### Server and process monitoring

![Server and process monitoring](docs/screenshots/en/monitor.png)

### Rich-text notes

![Rich-text notes](docs/screenshots/en/notes.png)

### SSH key management

![SSH key management](docs/screenshots/en/keys.png)

### Keyword highlighting

![Keyword highlighting](docs/screenshots/en/highlight.png)

## Getting started

After installing a version with the updater, use **Settings → About** to check for, download, and install new versions on Windows, macOS, and Linux (AppImage).

1. Install a package from [Releases](https://github.com/apesome/Netape/releases), when available, or build from source.
2. Add a host with its address, port and authentication method, then open it to start a session. You can also open a local terminal.
3. Open **Transfer** to browse an SSH host's files. Install a protocol plugin for FTP, SMB, S3 or WebDAV.
4. In **Settings → AI assistant**, configure an endpoint, API key and model. Open the assistant from the terminal toolbar. Review terminal context before sharing it with a provider.
5. Switch the interface in **Settings → Appearance → Language**. Use the links above to switch README language.

## Development

Prerequisites: Rust stable, npm, **Node.js 22.18+** (including native TypeScript support for the Node tests), and [Tauri platform dependencies](https://v2.tauri.app/start/prerequisites/). On Windows, normally install Microsoft C++ Build Tools, Windows SDK and WebView2.

From the project root:

```bash
npm ci
npm run build
cargo run
```

`cargo run` embeds `dist/` at compile time. It does not start Vite or build the frontend. After frontend changes, finish `npm run build` before restarting Cargo. Do not run those two builds in parallel.

```bash
# Frontend-only preview; native features require Tauri
npm run dev

# Type-check and build the frontend
npm run build

# Frontend logic tests
node --test tests/*.test.mjs

# Desktop installer (also builds the frontend)
npm run tauri -- build
```

Bundles are written under `target/release/bundle/`, or `target/<target-triple>/release/bundle/` with an explicit Rust target. Packaging requires the corresponding platform's toolchain.

On Windows, a missing `link.exe` normally indicates missing MSVC prerequisites. If you intentionally use an installed GNU Rust toolchain and MinGW, select them explicitly (adjust the path):

```powershell
$env:Path = 'C:\msys64\mingw64\bin;' + $env:Path
cargo +stable-x86_64-pc-windows-gnu run
```

## Plugins

Plugins are separate executables with a `plugin.json` manifest, communicating over JSON-RPC on standard input/output. SFTP is built in. Plugins provide FTP, SMB, S3, [WebDAV](docs/webdav-plugin.md) and [serial terminals](docs/serial-plugin.md).

The marketplace supports a **signed HTTPS catalog** and target-specific downloads, with progress, cancellation, integrity checks and staged installation. Local-folder installation remains available in **Settings → Plugins**. Plugins are installed under `~/.netape/plugins/<id>/`.

For development, `NETAPE_PLUGIN_CATALOG` points to a local catalog with one subfolder per plugin. The app also looks for `plugins-dist/` beside its executable, then in the source tree. This folder is ignored by Git and is not automatically included in an installer.

FTP packages cover Windows x64, macOS Intel/Apple Silicon and Linux x64/ARM64. SMB 1.0.0 adds SMB 2/3 support on macOS and Linux and requires a Netape build with cross-platform SMB enabled. Netape 1.0.1 adds [S3 connections](docs/s3-plugin.md). Published packages are listed in the [signed catalog](https://apesome.github.io/Netape/plugins/v4/index.json). See the [plugin guide](docs/plugin-distribution.md) and [release guide](docs/github-release.md) for packaging details.

## Project layout

```text
src/                       Desktop UI, terminals, AI and translations
src-tauri/                 Desktop commands and native integrations
crates/
  netape-domain/           Domain models and managers
  netape-store/            SQLite persistence and settings
  netape-protocol/         SSH, Telnet and proxy support
  netape-pty/              Local terminal abstraction
  netape-terminal/         Terminal core types
  netape-ftp/              FTP plugin executable
  netape-smb/              SMB plugin executable
  netape-s3/               S3 plugin executable
public/                    Icons and static assets
tests/                     Frontend logic tests
docs/                      Design notes, guides and screenshots
licenses/                  Third-party license notices
```

## Contributing

Open an [issue](https://github.com/apesome/Netape/issues) with your OS, app version, reproduction steps and sanitized logs. UI reports benefit from screenshots. Never include passwords, API keys or private keys.

For code changes, describe the resulting behavior and validation. Run the frontend build and relevant tests; Rust changes also need the appropriate Cargo checks. See the [AI assistant notes](docs/ai-assistant.md) for that subsystem's design.

## License

Licensed under [AGPL-3.0](LICENSE) (version 3 only). Third-party notices are kept in [licenses/](licenses/).

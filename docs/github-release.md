# GitHub 创建、打包与发布

仓库：<https://github.com/apesome/Netape>。主程序、FTP、SMB 同仓库维护，独立版本发布。Windows 使用 x64 GNU；macOS 和 Linux 使用独立原生 runner 构建 x64、ARM64。CI 固定使用 Rust `1.95.0`，避免新版 Cargo 构建目录变化影响当前 Tauri 构建依赖；升级工具链时先运行仅构建验证。

应用从 `1.0.0` 开始发布，首个发行标签为 `v1.0.0`。安装包同时包含项目许可证和合并后的第三方许可文件。

## 首次配置

1. 在 GitHub 创建公开仓库，推送源码到 `main`。
2. 在 **Settings → Pages → Build and deployment → Source** 选择 **GitHub Actions**。
3. 在 **Settings → Secrets and variables → Actions** 添加 `PLUGIN_CATALOG_PRIVATE_KEY`，值为本机 `~/.netape/publisher/catalog-key.pem` 的完整内容。不要提交私钥文件；公钥保存在 `config/plugin-market.json`。

也可以用已登录的 GitHub CLI 设置仓库和密钥。以下命令在仓库根目录运行，首次推送前应确认 GitHub 上的同名仓库是空的。

```powershell
gh auth login --hostname github.com
gh repo create apesome/Netape --public --description "A modern terminal and SSH client with AI assistance, file transfers and downloadable plugins."
git push -u origin main
gh api --method POST repos/apesome/Netape/pages -f build_type=workflow
Get-Content -Raw "$env:USERPROFILE/.netape/publisher/catalog-key.pem" |
  gh secret set PLUGIN_CATALOG_PRIVATE_KEY --repo apesome/Netape
```

## 之后发布新版本

1. 同步更新根 `Cargo.toml`、`package.json`、`package-lock.json`、`Cargo.lock` 和 `src-tauri/tauri.conf.json` 的应用版本。构建检查通过后提交，发布脚本会核对应用版本是否一致。
2. 修改了插件时，同步更新对应 crate 的 `Cargo.toml` 与 `plugin.json`。未修改的插件继续使用已经发布的原始包。
3. 推送源码到 `main`，打开 **Actions → Publish Windows release → Run workflow**。默认勾选 `publish`；取消勾选时仅验证构建并保存 artifacts，不创建 Release 或部署 Pages。

例如从 `1.0.0` 升到 `1.0.1`，先将根 `Cargo.toml` 中 `[workspace.package]` 的版本和 `src-tauri/tauri.conf.json` 的版本改为 `1.0.1`，然后运行：

```powershell
$version = '1.0.1'
npm version $version --no-git-tag-version
cargo +stable-x86_64-pc-windows-gnu metadata --format-version 1 | Out-Null
git status --short
git add -A
git diff --cached --check
git commit -m "Release v$version"
git push origin main

gh workflow run publish-windows.yml --repo apesome/Netape --ref main -f publish=true
gh run list --repo apesome/Netape --workflow publish-windows.yml --limit 1
gh run watch <Windows运行ID> --repo apesome/Netape --exit-status

gh workflow run publish-unix.yml --repo apesome/Netape --ref main -f publish=true
gh run list --repo apesome/Netape --workflow publish-unix.yml --limit 1
gh run watch <Unix运行ID> --repo apesome/Netape --exit-status
gh release view "v$version" --repo apesome/Netape
```

将 `<Windows运行ID>` 和 `<Unix运行ID>` 替换为 `gh run list` 给出的数字。首次发布时版本已经一致，可从提交和推送开始。发布工作流会创建版本标签。只打包验证时传 `-f publish=false`。

只想在 Windows 本机生成安装包时，可以运行：

```powershell
$env:RUSTUP_TOOLCHAIN = 'stable-x86_64-pc-windows-gnu'
$env:PATH = 'C:\msys64\mingw64\bin;' + $env:PATH
npm ci
npm run tauri -- build --target x86_64-pc-windows-gnu --bundles nsis,msi
Get-ChildItem target/x86_64-pc-windows-gnu/release/bundle/nsis/*.exe,
              target/x86_64-pc-windows-gnu/release/bundle/msi/*.msi
```

工作流执行测试、构建 NSIS EXE 和 WiX MSI、打包 FTP/SMB、复用相同插件版本的已发布文件、签名并校验索引，再发布：

- 应用标签：`v<应用版本>`，包含安装器、SHA-256 与 GitHub 自动提供的对应源码。
- 插件标签：`plugin-ftp-v<版本>`、`plugin-smb-v<版本>`，包含归档和 SHA-256。
- GitHub Pages：`https://apesome.github.io/Netape/plugins/v1/index.json` 及 `.sig`，同时留存为该发布任务的 `signed-plugin-catalog` artifact。

已有应用安装包、插件归档不会覆盖；相同名称必须具有相同 SHA-256。修改代码后发布新包时必须提升版本。首次补齐此前缺失的平台可使用下述追加流程。Release 标签对应原始源码提交；后补平台另外附带具体源码提交记录。构建产物还会保存在该次 Actions 的 artifacts 中，便于排查。

安装器暂未配置 Windows Authenticode 签名。FTP/SMB 在线目录按完整 Rust target 匹配；SMB 仅支持 `x86_64-pc-windows-gnu`。

EXE 的安装与卸载图标使用 Netape 图标，向导使用定制页眉和侧栏。MSI 的产品图标、横幅和欢迎页使用相同品牌素材。素材位于 `src-tauri/installer/`，路径在 `src-tauri/tauri.conf.json` 中配置。MSI 文件在资源管理器里显示的图标由 Windows 的文件类型关联决定。

## macOS 和 Linux 发布

先完成 Windows 发布以创建应用 Release 和插件 Release，再运行 **Actions → Publish macOS and Linux release**。四个目标全部构建成功后才执行发布；取消 `publish` 仅保留构建产物。

| Runner | Rust target | 安装格式 |
| --- | --- | --- |
| macos-15-intel | x86_64-apple-darwin | DMG |
| macos-15 | aarch64-apple-darwin | DMG |
| ubuntu-22.04 | x86_64-unknown-linux-gnu | DEB、AppImage |
| ubuntu-24.04-arm | aarch64-unknown-linux-gnu | DEB、AppImage |

发布器验证每个平台的源码提交、版本、文件大小及 SHA-256，向当前应用 Release 追加安装器、校验文件和 `.build.json` 源码记录。FTP 向同版本插件 Release 追加缺失的平台，任何已存在归档都必须字节一致。SMB 仅支持 Windows。合并目录前从 Pages 下载并验签，合并时保留 Windows 记录，再签名部署至 Pages。请先等 Windows 发布的 Pages 部署成功。

Linux x64 以 Ubuntu 22.04 为基础，ARM64 以 Ubuntu 24.04 为基础，需要 WebKitGTK 4.1。macOS 安装包未使用 Developer ID 签名或公证。CI 检查原生编译和打包，不等同于在各系统上完成交互式终端、SSH 和文件传输测试。

## 本地发布

先安装并登录 GitHub CLI，准备 Rust GNU、MinGW、Node.js 和 NSIS 构建环境：

```powershell
$env:RUSTUP_TOOLCHAIN = 'stable-x86_64-pc-windows-gnu'
$env:PATH = 'C:\msys64\mingw64\bin;' + $env:PATH
npm ci
node --test tests/*.test.mjs
npm run build
cargo test --locked -p netape-plugin-package
npm run tauri -- build --target x86_64-pc-windows-gnu --bundles nsis,msi
node scripts/plugin-release.mjs pack --id ftp --target x86_64-pc-windows-gnu
node scripts/plugin-release.mjs pack --id smb --target x86_64-pc-windows-gnu
node scripts/github-release.mjs --prepare
node scripts/plugin-release.mjs sign
cargo run --locked -p netape-plugin-package --example verify_release -- config/plugin-market.json plugin-release x86_64-pc-windows-gnu
git push origin main
node scripts/github-release.mjs
```

本地发布后，将脚本生成的 `plugin-release/site` 部署到 Pages。完整发布工作流会自动部署。需要重部署时，运行 **Actions → Deploy published plugin catalog** 并填写对应 Windows 或 Unix 发布任务的 run ID，工作流将下载留存的签名目录并验签后重新部署。签名索引默认 60 天有效，到期前重新生成并签名。

脚本支持 `--repository owner/repo`、`--target <完整提交 SHA>`、`--installer <EXE 路径>`、`--msi <MSI 路径>`、`--out <插件输出目录>`。发布前确认远程源码已包含本次更改。

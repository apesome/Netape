# GitHub 创建、打包与发布

主程序和 FTP、SMB、S3、Serial、WebDAV 插件都在 [Netape 仓库](https://github.com/apesome/Netape)维护并独立发版。Windows 使用 x64 GNU。macOS 和 Linux 使用各自的原生 runner 构建 x64 和 ARM64。CI 使用 Rust `1.95.0`。

应用从 `1.0.0` 开始发布，首个发行标签为 `v1.0.0`。安装包同时包含项目许可证和合并后的第三方许可文件。

## 首次配置

1. 在 GitHub 创建公开仓库，推送源码到 `main`。
2. 在 **Settings → Pages → Build and deployment → Source** 选择 **GitHub Actions**。
3. 在 **Settings → Secrets and variables → Actions** 添加 `PLUGIN_CATALOG_PRIVATE_KEY`，值为本机 `~/.netape/publisher/catalog-key.pem` 的完整内容。不要提交私钥文件；公钥保存在 `config/plugin-market.json`。
4. 添加 `TAURI_SIGNING_PRIVATE_KEY`，值为本机 `~/.netape/publisher/updater.key` 的完整内容。如果签名密钥设有密码，再添加 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。更新器公钥保存在 `src-tauri/tauri.conf.json`。后续发布需要使用同一把签名密钥，已安装的客户端用内置公钥校验更新。

也可以用已登录的 GitHub CLI 设置仓库和密钥。以下命令在仓库根目录运行，首次推送前应确认 GitHub 上的同名仓库是空的。

```powershell
gh auth login --hostname github.com
gh repo create apesome/Netape --public --description "A modern terminal and SSH client with AI assistance, file transfers and downloadable plugins."
git push -u origin main
gh api --method POST repos/apesome/Netape/pages -f build_type=workflow
Get-Content -Raw "$env:USERPROFILE/.netape/publisher/catalog-key.pem" |
  gh secret set PLUGIN_CATALOG_PRIVATE_KEY --repo apesome/Netape
Get-Content -Raw "$env:USERPROFILE/.netape/publisher/updater.key" |
  gh secret set TAURI_SIGNING_PRIVATE_KEY --repo apesome/Netape
```

## 之后发布新版本

1. 同步更新根 `Cargo.toml`、`package.json`、`package-lock.json`、`Cargo.lock` 和 `src-tauri/tauri.conf.json` 的应用版本。构建检查通过后提交，发布脚本会核对应用版本是否一致。
2. 修改了插件时，同步更新对应 crate 的 `Cargo.toml` 与 `plugin.json`。未修改的插件继续使用已经发布的原始包。
3. 推送源码到 `main`，再推送与应用版本一致的标签。Windows 安装包发布后立即同步 CNB；Linux 和 macOS 分别发布并追加到同一版本的 CNB 镜像。标签发布失败时，Actions 最多自动重试失败任务两次。

工作流会将签名后的更新包和各平台的 `netape-update-*.json` 一起上传到应用 Release，并将清单同步到 GitHub Pages 的 `updates/`。Windows 的 EXE、MSI 安装版、macOS 的应用和 Linux 的 AppImage 可在「设置 → 关于」下载并安装更新。Linux 的 DEB 安装版通过系统包管理更新。首次从旧版迁移时，需要先安装带更新器的版本。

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

git tag -a "v$version" -m "Netape v$version"
git push origin "refs/tags/v$version"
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

工作流执行测试，构建 NSIS EXE 和 WiX MSI，打包插件。对于已发布的插件版本，工作流复用原有文件。索引经过签名和校验后随应用发布。

- 应用标签：`v<应用版本>`，包含安装器、SHA-256 与 GitHub 自动提供的对应源码。
- 插件使用 `plugin-<插件 ID>-v<版本>` 标签，发行页包含归档和 SHA-256。
- GitHub Pages 同时发布 `plugins/v1/` 至 `plugins/v4/` 的签名索引：从 FTP/SMB 开始，逐代加入 S3、Serial 和 WebDAV。

已有应用安装包、插件归档不会覆盖；相同名称必须具有相同 SHA-256。修改代码后发布新包时必须提升版本。首次补齐此前缺失的平台可使用下述追加流程。Release 标签对应原始源码提交；后补平台另外附带具体源码提交记录。构建产物还会保存在该次 Actions 的 artifacts 中，便于排查。

安装器暂未配置 Windows Authenticode 签名。在线插件目录按完整 Rust target 匹配。Windows 使用 `x86_64-pc-windows-gnu`，macOS 和 Linux 使用下表的目标。

EXE 的安装与卸载图标使用 Netape 图标，向导使用定制页眉和侧栏。MSI 的产品图标、横幅和欢迎页使用相同品牌素材。素材位于 `src-tauri/installer/`，路径在 `src-tauri/tauri.conf.json` 中配置。MSI 文件在资源管理器里显示的图标由 Windows 的文件类型关联决定。

## macOS 签名和公证

在 GitHub Actions 的仓库 Secrets 中配置 `APPLE_CERTIFICATE`（Base64 编码的 Developer ID Application 证书与私钥 .p12）、`APPLE_CERTIFICATE_PASSWORD`、`APPLE_SIGNING_IDENTITY`、`APPLE_ID`、`APPLE_PASSWORD`（应用专用密码）和 `APPLE_TEAM_ID`。可参考 [Tauri macOS 签名指南](https://v2.tauri.app/distribute/sign/macos/)。

凭据齐全后，发布流程会检查应用签名和公证票据，再提交 DMG 进行公证并检查票据。所有 Apple 凭据均未配置时，继续生成未通过 Apple 公证的安装包。部分配置会使此次 macOS 打包失败。

## CNB 下载镜像

[Netape 的 CNB 仓库](https://cnb.cool/apesome/Netape)提供安装包镜像。Windows、Linux 和 macOS 的发布任务成功后分别同步，也可在 **Mirror Netape release to CNB** 手动填写版本标签补发。

在 GitHub Actions 中配置一个 `CNB_TOKEN` Secret。对应的 CNB 访问令牌限定在 `apesome/Netape` 仓库，授予 `repo-code` 和 `repo-release` 读写权限。镜像任务用同一枚令牌推送源码标签和发布安装包。

镜像复用 GitHub 已发布的安装包和签名。CNB 更新清单在对应安装包上传后再发布。界面语言为中文时，客户端优先使用 CNB 检查和下载更新；其他语言优先使用 GitHub。首选来源不可用或没有找到可安装的新版时会查询另一个来源。下载安装包失败时，只有备用来源提供同一版本才会重试，下载后仍校验签名。

## macOS 和 Linux 发布

Windows 发布并部署插件目录后，标签工作流会自动并行构建 Linux 和 macOS。每个平台的两个架构都构建成功后，即可独立发布并同步 CNB。需要手动补包时，在 **Actions → Publish macOS and Linux release** 选择平台；取消 `publish` 仅保留构建产物。

| Runner | Rust target | 安装格式 |
| --- | --- | --- |
| macos-15-intel | x86_64-apple-darwin | DMG |
| macos-15 | aarch64-apple-darwin | DMG |
| ubuntu-22.04 | x86_64-unknown-linux-gnu | DEB、AppImage |
| ubuntu-24.04-arm | aarch64-unknown-linux-gnu | DEB、AppImage |

发布器验证每个平台的源码提交、版本、文件大小及 SHA-256，向当前应用 Release 追加安装器、校验文件和 `.build.json` 源码记录。同版本插件 Release 会追加缺失的平台，已发布归档经校验后复用。合并目录前从 Pages 下载并验签，合并时保留 Windows 记录，再签名部署至 Pages。请先等 Windows 发布的 Pages 部署成功。

Linux x64 以 Ubuntu 22.04 为基础，ARM64 以 Ubuntu 24.04 为基础，需要 WebKitGTK 4.1。macOS 的签名和公证取决于仓库的 Apple 凭据配置。CI 检查原生编译和打包，不等同于在各系统上完成交互式终端、SSH 和文件传输测试。

## 本地发布

先安装并登录 GitHub CLI，准备 Rust GNU、MinGW、Node.js 和 NSIS 构建环境：

```powershell
$env:RUSTUP_TOOLCHAIN = 'stable-x86_64-pc-windows-gnu'
$env:PATH = 'C:\msys64\mingw64\bin;' + $env:PATH
npm ci
node --test tests/*.test.mjs
npm run build
cargo test --locked -p netape-plugin-package -p netape-s3
$env:TAURI_SIGNING_PRIVATE_KEY = "$env:USERPROFILE/.netape/publisher/updater.key"
try {
  npm run tauri -- build --config src-tauri/tauri.release.conf.json --target x86_64-pc-windows-gnu --bundles nsis,msi
} finally {
  Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY
}
node scripts/plugin-release.mjs pack --id ftp --target x86_64-pc-windows-gnu
node scripts/plugin-release.mjs pack --id smb --target x86_64-pc-windows-gnu
node scripts/plugin-release.mjs pack --id s3 --target x86_64-pc-windows-gnu
node scripts/plugin-release.mjs pack --id serial --target x86_64-pc-windows-gnu
node scripts/github-release.mjs --prepare
node scripts/plugin-release.mjs sign --site plugin-release/site
cargo run --locked -p netape-plugin-package --example verify_release -- config/plugin-market.json plugin-release x86_64-pc-windows-gnu
git push origin main
node scripts/github-release.mjs
```

本地发布后，将脚本生成的 `plugin-release/site` 部署到 Pages。完整发布工作流会自动部署。需要重部署时，运行 **Actions → Deploy published plugin catalog** 并填写对应 Windows 或 Unix 发布任务的 run ID，工作流优先选择合并后的签名目录，未生成时选用 Windows 目录。也可填写 artifact ID 指定签名目录。工作流验签后部署。签名索引默认 60 天有效，到期前重新生成并签名。

脚本支持 `--repository owner/repo`、`--target <完整提交 SHA>`、`--installer <EXE 路径>`、`--msi <MSI 路径>`、`--out <插件输出目录>`。发布前确认远程源码已包含本次更改。

import { createHash, createPrivateKey, createPublicKey, verify } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, readdirSync, copyFileSync } from 'node:fs';
import { resolve, dirname, join, basename } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { writePluginCatalogs } from './write-plugin-catalogs.mjs';
import { writeAppUpdateManifest } from './app-update-release.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const targets = {
  'x86_64-apple-darwin': { label: 'macos_x64', extensions: ['dmg'], update: { platform: 'darwin-x86_64', format: 'app', ext: 'app.tar.gz' } },
  'aarch64-apple-darwin': { label: 'macos_arm64', extensions: ['dmg'], update: { platform: 'darwin-aarch64', format: 'app', ext: 'app.tar.gz' } },
  'x86_64-unknown-linux-gnu': { label: 'linux_x64', extensions: ['deb', 'AppImage'], update: { platform: 'linux-x86_64', format: 'appimage', ext: 'AppImage' } },
  'aarch64-unknown-linux-gnu': { label: 'linux_arm64', extensions: ['deb', 'AppImage'], update: { platform: 'linux-aarch64', format: 'appimage', ext: 'AppImage' } },
};
const pluginIds = ['ftp', 's3', 'serial', 'smb', 'webdav'];
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const save = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + '\n');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024, ...options });
  if (result.status !== 0) throw new Error(result.stderr || result.error?.message || `${command} failed`);
  return result.stdout;
}
const gh = args => run(process.env.GH_PATH || 'gh', args);
const files = directory => readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(join(directory, entry.name)) : entry.isFile() ? [join(directory, entry.name)] : []);
function checkedFile(directory, entry) {
  if (!/^[\w.-]+$/.test(entry.name) || entry.name === '.' || entry.name === '..') throw new Error('Invalid artifact name');
  const bytes = readFileSync(join(directory, entry.name));
  if (digest(bytes) !== entry.sha256 || bytes.length !== entry.size) throw new Error(`Artifact checksum mismatch: ${entry.name}`);
  return join(directory, entry.name);
}
export function validateBundle(directory, version, commit) {
  const manifest = read(join(directory, 'build.json'));
  const config = targets[manifest.target];
  if (!config || manifest.version !== version || manifest.commit !== commit || !/^[a-f0-9]{40}$/.test(commit)) throw new Error('Build provenance mismatch');
  if (manifest.assets.length !== config.extensions.length) throw new Error('Missing platform installer');
  const expected = config.extensions.map(ext => `Netape_${version}_${config.label}.${ext}`);
  if (new Set(manifest.assets.map(item => item.name)).size !== expected.length || manifest.assets.some(item => !expected.includes(item.name))) throw new Error('Unexpected platform installer');
  for (const entry of manifest.assets) checkedFile(directory, entry);
  return manifest;
}
export function mergeCatalog(current, addition) {
  const merged = structuredClone(current);
  for (const plugin of addition.plugins) {
    const existing = merged.plugins.find(item => item.id === plugin.id);
    if (!pluginIds.includes(plugin.id) || !existing || existing.version !== plugin.version) throw new Error('Plugin version conflict');
    for (const [target, artifact] of Object.entries(plugin.platforms)) {
      if (!targets[target]) throw new Error('Unexpected plugin platform');
      if (existing.platforms[target] && JSON.stringify(existing.platforms[target]) !== JSON.stringify(artifact)) throw new Error('Immutable plugin platform conflict');
      existing.platforms[target] = artifact;
    }
  }
  return merged;
}
export function publishedPluginArtifact(artifact, name, assets) {
  const archive = assets.find(asset => asset.name === name);
  const checksum = assets.find(asset => asset.name === `${name}.sha256`);
  if (!archive && !checksum) return null;
  const sha256 = archive?.digest?.match(/^sha256:([a-f0-9]{64})$/)?.[1];
  if (!sha256 || archive.state !== 'uploaded' || checksum?.state !== 'uploaded'
    || !Number.isSafeInteger(archive.size) || archive.size <= 0
    || checksum.digest !== `sha256:${digest(`${sha256}  ${name}\n`)}`) {
    throw new Error(`Invalid published archive or checksum: ${name}`);
  }
  return { ...artifact, size: archive.size, sha256 };
}
function stage(target) {
  const config = targets[target];
  if (!config) throw new Error('Unsupported target');
  const version = read(join(root, 'package.json')).version;
  const output = join(root, 'plugin-release/unix', target);
  mkdirSync(output, { recursive: true });
  const bundleFiles = files(join(root, 'target', target, 'release/bundle'));
  function stageFile(ext) {
    const matches = bundleFiles.filter(path => path.endsWith(`.${ext}`));
    if (matches.length !== 1) throw new Error(`Expected exactly one .${ext} bundle file`);
    const name = `Netape_${version}_${config.label}.${ext}`;
    const bytes = readFileSync(matches[0]);
    copyFileSync(matches[0], join(output, name));
    const sha256 = digest(bytes);
    writeFileSync(join(output, `${name}.sha256`), `${sha256}  ${name}\n`);
    return { name, sha256, size: bytes.length };
  }
  const assets = config.extensions.map(stageFile);
  const { ext } = config.update;
  const packageAsset = assets.find(asset => asset.name.endsWith(`.${ext}`)) ?? stageFile(ext);
  const signatureAsset = stageFile(`${ext}.sig`);
  const updater = { package: packageAsset, signature: signatureAsset };
  save(join(output, 'build.json'), { version, target, commit: run('git', ['rev-parse', 'HEAD']).trim(), assets, updater });
  console.log(`Staged ${target}: ${assets.map(item => item.name).join(', ')}`);
}
export function validateUnixTargets(platform, built) {
  if (!['linux', 'macos'].includes(platform)) throw new Error('Expected linux or macos');
  const suffix = platform === 'linux' ? '-linux-gnu' : '-apple-darwin';
  const expected = Object.keys(targets).filter(target => target.endsWith(suffix));
  const builtTargets = new Set(built);
  if (built.length !== expected.length || expected.some(target => !builtTargets.has(target))) {
    throw new Error(`Expected exactly these platform builds: ${expected.join(', ')}`);
  }
}

async function publish(platform) {
  const repository = process.env.GITHUB_REPOSITORY || 'apesome/Netape';
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error('Invalid repository');
  const version = read(join(root, 'package.json')).version;
  if (version !== read(join(root, 'src-tauri/tauri.conf.json')).version) throw new Error('App version mismatch');
  const commit = run('git', ['rev-parse', 'HEAD']).trim();
  const output = join(root, 'plugin-release');
  const directories = readdirSync(join(output, 'unix')).map(name => join(output, 'unix', name));
  const builds = directories.map(directory => ({ directory, manifest: validateBundle(directory, version, commit) }));
  validateUnixTargets(platform, builds.map(item => item.manifest.target));
  const appTag = `v${version}`;
  const releaseInfo = tag => JSON.parse(gh(['api', `repos/${repository}/releases/tags/${tag}`]));
  const appRelease = releaseInfo(appTag);
  const releases = new Map([[appTag, appRelease]]);
  const getRelease = tag => {
    if (!releases.has(tag)) releases.set(tag, releaseInfo(tag));
    return releases.get(tag);
  };
  const trust = read(join(root, 'config/plugin-market.json'));
  const readCatalogFile = async url => {
    const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`Plugin catalog download failed: HTTP ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  };
  const [catalogBytes, signatureBytes] = await Promise.all([
    readCatalogFile(trust.indexUrl),
    readCatalogFile(`${trust.indexUrl}.sig`),
  ]);
  const signature = JSON.parse(signatureBytes);
  const publicHex = trust.keys[signature.keyId];
  if (!/^[a-f0-9]{64}$/.test(publicHex || '')) throw new Error('Unknown catalog key');
  const publicKey = createPublicKey({ key: Buffer.from(`302a300506032b6570032100${publicHex}`, 'hex'), format: 'der', type: 'spki' });
  if (!verify(null, catalogBytes, publicKey, Buffer.from(signature.signature, 'base64'))) throw new Error('Invalid existing catalog signature');
  const privateKey = createPrivateKey(process.env.PLUGIN_CATALOG_PRIVATE_KEY || readFileSync(process.env.NETAPE_CATALOG_KEY_FILE || '', 'utf8'));
  if (createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex') !== publicHex) throw new Error('Signing key mismatch');
  let catalog = JSON.parse(catalogBytes);
  for (const id of pluginIds) {
    const expected = read(join(root, `crates/netape-${id}/plugin.json`)).version;
    const plugin = catalog.plugins.find(item => item.id === id);
    if (plugin?.version !== expected || !plugin?.platforms['x86_64-pc-windows-gnu']) {
      throw new Error(`Deploy the matching Windows plugin catalog before publishing Unix packages (${id} ${expected})`);
    }
  }
  const uploads = [];
  for (const { directory, manifest } of builds) {
    for (const asset of manifest.assets) {
      const path = checkedFile(directory, asset);
      const checksum = `${asset.sha256}  ${asset.name}\n`;
      if (readFileSync(`${path}.sha256`, 'utf8') !== checksum) throw new Error('Checksum sidecar mismatch');
      uploads.push({ tag: appTag, path }, { tag: appTag, path: `${path}.sha256` });
    }
    const config = targets[manifest.target];
    const { platform, format, ext } = config.update;
    const packageName = `Netape_${version}_${config.label}.${ext}`;
    if (manifest.updater?.package?.name !== packageName || manifest.updater?.signature?.name !== `${packageName}.sig`) {
      throw new Error(`Missing signed updater package for ${manifest.target}`);
    }
    const updatePackage = checkedFile(directory, manifest.updater.package);
    const updateSignature = checkedFile(directory, manifest.updater.signature);
    if (!manifest.assets.some(asset => asset.name === packageName)) {
      const checksum = `${manifest.updater.package.sha256}  ${packageName}\n`;
      if (readFileSync(`${updatePackage}.sha256`, 'utf8') !== checksum) throw new Error('Updater checksum sidecar mismatch');
      uploads.push({ tag: appTag, path: updatePackage }, { tag: appTag, path: `${updatePackage}.sha256` });
    }
    const updateFeed = writeAppUpdateManifest(output, repository, version, platform, { [format]: updatePackage });
    uploads.push({ tag: appTag, path: updateSignature }, { tag: appTag, path: updateFeed });
    const provenance = join(output, `Netape_${version}_${config.label}.build.json`);
    save(provenance, manifest);
    uploads.push({ tag: appTag, path: provenance });
    const pluginsDirectory = join(directory, 'plugins');
    const partial = read(join(pluginsDirectory, 'index.json'));
    if (partial.plugins.map(plugin => plugin.id).sort().join() !== pluginIds.join()) throw new Error('Missing or duplicate transfer plugin');
    for (const plugin of partial.plugins) {
      if (Object.keys(plugin.platforms).join() !== manifest.target) throw new Error('Plugin build target mismatch');
      const artifact = plugin.platforms[manifest.target];
      const tag = `plugin-${plugin.id}-v${plugin.version}`;
      const name = `netape-${plugin.id}-${plugin.version}-${manifest.target}.tar.gz`;
      const url = `https://github.com/${repository}/releases/download/${tag}/${name}`;
      if (artifact.url !== url || artifact.archive !== 'tar.gz') throw new Error('Plugin archive mismatch');
      const path = checkedFile(pluginsDirectory, { ...artifact, name });
      if (readFileSync(`${path}.sha256`, 'utf8') !== `${artifact.sha256}  ${name}\n`) throw new Error('Plugin checksum sidecar mismatch');
      const published = publishedPluginArtifact(artifact, name, getRelease(tag).assets);
      if (published) plugin.platforms[manifest.target] = published;
      else uploads.push({ tag, path }, { tag, path: `${path}.sha256` });
    }
    catalog = mergeCatalog(catalog, partial);
  }
  // Validate every immutable destination before performing the first upload.
  for (const upload of uploads) {
    const existing = getRelease(upload.tag).assets.find(item => item.name === basename(upload.path));
    if (existing) {
      if (existing.digest !== `sha256:${digest(readFileSync(upload.path))}`) throw new Error(`Published asset differs: ${existing.name}`);
      upload.skip = true;
    }
  }
  for (const upload of uploads) {
    if (!upload.skip) gh(['release', 'upload', upload.tag, upload.path, '--repo', repository]);
    console.log(`${upload.skip ? 'Verified' : 'Uploaded'} ${upload.tag}/${basename(upload.path)}`);
  }
  catalog.generatedAt = Math.floor(Date.now() / 1000);
  catalog.expiresAt = catalog.generatedAt + 60 * 86400;
  writePluginCatalogs(join(output, 'site'), catalog, privateKey, signature.keyId);
  const label = platform === 'linux' ? 'Linux' : 'macOS';
  const description = platform === 'linux'
    ? 'x64 (Ubuntu 22.04+) and ARM64 (Ubuntu 24.04+) DEB and AppImage, requiring WebKitGTK 4.1.'
    : 'Intel x64 and Apple Silicon ARM64 DMG.';
  const marker = `\n## ${label} packages\n`;
  const notesBody = (appRelease.body || '').split(marker);
  const remaining = notesBody[1]?.indexOf('\n## ') ?? -1;
  const previous = notesBody[0] + (remaining >= 0 ? notesBody[1].slice(remaining) : '');
  const notes = join(output, 'unix-release-notes.md');
  writeFileSync(notes, previous.trimEnd() + '\n' + marker + `\n${description} SHA-256 files and build provenance accompany the installers.\n\nPlatform package source: https://github.com/${repository}/tree/${commit}\n`);
  gh(['release', 'edit', appTag, '--repo', repository, '--notes-file', notes]);
  writeFileSync(join(output, 'site/.nojekyll'), '');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === 'stage') stage(process.argv[3]);
  else if (process.argv[2] === 'publish') await publish(process.argv[3]);
  else throw new Error('Usage: node scripts/unix-release.mjs stage TARGET | publish linux|macos');
}

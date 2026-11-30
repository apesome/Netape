import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const updateFormats = new Map([
  ['windows-x86_64', ['nsis', 'msi']],
  ['darwin-x86_64', ['app']],
  ['darwin-aarch64', ['app']],
  ['linux-x86_64', ['appimage']],
  ['linux-aarch64', ['appimage']],
]);

function validSignature(signature) {
  return typeof signature === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(signature)
    && Buffer.from(signature, 'base64').toString('utf8').startsWith('untrusted comment: ');
}

export function writeAppUpdateManifest(output, repository, version, platform, packages) {
  const platforms = {};
  for (const [format, path] of Object.entries(packages)) {
    const signature = readFileSync(`${path}.sig`, 'utf8').trim();
    if (!validSignature(signature)) {
      throw new Error(`Invalid updater signature for ${basename(path)}`);
    }
    platforms[`${platform}-${format}`] = {
      signature,
      url: `https://github.com/${repository}/releases/download/v${version}/${encodeURIComponent(basename(path))}`,
    };
  }
  const manifest = join(output, `netape-update-${platform}.json`);
  writeFileSync(manifest, JSON.stringify({ version, platforms }, null, 2) + '\n');
  return manifest;
}

export function validateAppUpdateManifest(bytes, repository, tag, platform, assetNames) {
  const { version, platforms } = JSON.parse(bytes);
  const formats = updateFormats.get(platform);
  if (!formats || `v${version}` !== tag || Object.keys(platforms ?? {}).length !== formats.length) {
    throw new Error(`Invalid updater manifest for ${platform} at ${tag}`);
  }
  const prefix = `https://github.com/${repository}/releases/download/${tag}/`;
  for (const format of formats) {
    const entry = platforms[`${platform}-${format}`];
    if (!validSignature(entry?.signature) || typeof entry.url !== 'string' || !entry.url.startsWith(prefix)) {
      throw new Error(`Invalid updater entry for ${platform}-${format}`);
    }
    const name = decodeURIComponent(entry.url.slice(prefix.length));
    if (!assetNames.has(name) || !assetNames.has(`${name}.sig`)) {
      throw new Error(`Updater package or signature missing from ${tag}: ${name}`);
    }
  }
}

function mirrorLatestRelease(site, repository) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error('Invalid GitHub repository');
  const gh = (args, encoding) => execFileSync(process.env.GH_PATH || 'gh', args, { encoding, windowsHide: true });
  const { tag_name: tag, assets } = JSON.parse(gh(['api', `repos/${repository}/releases/latest`], 'utf8'));
  if (!/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error(`Unexpected latest release tag: ${tag}`);
  const directory = join(site, 'updates');
  const assetNames = new Set(assets.filter(asset => asset.state === 'uploaded').map(asset => asset.name));
  for (const platform of updateFormats.keys()) {
    const name = `netape-update-${platform}.json`;
    if (!assetNames.has(name)) continue;
    const bytes = gh(['release', 'download', tag, '--repo', repository, '--pattern', name, '--output', '-']);
    validateAppUpdateManifest(bytes, repository, tag, platform, assetNames);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, name), bytes);
    console.log(`Staged ${tag}/${name} for GitHub Pages`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [action, site] = process.argv.slice(2);
  if (action !== 'mirror' || !site) throw new Error('Usage: node scripts/app-update-release.mjs mirror SITE');
  mirrorLatestRelease(site, process.env.GITHUB_REPOSITORY || 'apesome/Netape');
}

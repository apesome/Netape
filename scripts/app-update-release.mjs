import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

export function writeAppUpdateManifest(output, repository, version, platform, packages) {
  const platforms = {};
  for (const [format, path] of Object.entries(packages)) {
    const signature = readFileSync(`${path}.sig`, 'utf8').trim();
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(signature) ||
        !Buffer.from(signature, 'base64').toString('utf8').startsWith('untrusted comment: ')) {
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

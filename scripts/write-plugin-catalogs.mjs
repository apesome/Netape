import { sign } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function writePluginCatalogs(site, catalog, privateKey, keyId) {
  const legacy = { ...catalog, plugins: catalog.plugins.filter(plugin => ['FTP', 'SMB'].includes(plugin.protocol)) };
  for (const [version, index] of [['v1', legacy], ['v2', catalog]]) {
    const directory = join(site, 'plugins', version);
    const bytes = Buffer.from(JSON.stringify(index, null, 2) + '\n');
    const signature = sign(null, bytes, privateKey).toString('base64');
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'index.json'), bytes);
    writeFileSync(join(directory, 'index.json.sig'), JSON.stringify({ keyId, signature }, null, 2) + '\n');
  }
}

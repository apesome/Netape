import { sign } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function pluginCatalogVersions(catalog) {
  const legacy = { ...catalog, plugins: catalog.plugins.filter(plugin => ['FTP', 'SMB'].includes(plugin.protocol)) };
  const previous = { ...catalog, plugins: catalog.plugins.filter(plugin => ['FTP', 'SMB', 'S3'].includes(plugin.protocol)) };
  const serial = { ...catalog, plugins: catalog.plugins.filter(plugin => ['FTP', 'SMB', 'S3', 'Serial'].includes(plugin.protocol)) };
  return [['v1', legacy], ['v2', previous], ['v3', serial], ['v4', catalog]];
}

export function writePluginCatalogs(site, catalog, privateKey, keyId) {
  for (const [version, index] of pluginCatalogVersions(catalog)) {
    const directory = join(site, 'plugins', version);
    const bytes = Buffer.from(JSON.stringify(index, null, 2) + '\n');
    const signature = sign(null, bytes, privateKey).toString('base64');
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'index.json'), bytes);
    writeFileSync(join(directory, 'index.json.sig'), JSON.stringify({ keyId, signature }, null, 2) + '\n');
  }
}

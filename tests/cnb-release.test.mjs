import assert from 'node:assert/strict';
import test from 'node:test';
import { cnbUpdateManifest } from '../scripts/cnb-release.mjs';

const signature = Buffer.from('untrusted comment: test signature').toString('base64');
const installer = 'Netape_1.0.4_windows_x64_setup.exe';
const msi = 'Netape_1.0.4_windows_x64.msi';
const names = new Set([installer, msi, installer + '.sig', msi + '.sig']);
const base = 'https://github.com/apesome/Netape/releases/download/v1.0.4/';
const original = {
  version: '1.0.4',
  platforms: {
    'windows-x86_64-nsis': { url: base + installer, signature },
    'windows-x86_64-msi': { url: base + msi, signature },
  },
};

test('CNB update manifest rewrites downloads while preserving the signed package identity', () => {
  const result = JSON.parse(cnbUpdateManifest(JSON.stringify(original), 'v1.0.4', 'windows-x86_64', names));
  assert.equal(result.version, original.version);
  for (const [key, entry] of Object.entries(result.platforms)) {
    assert.equal(entry.url, original.platforms[key].url.replace(
      'https://github.com/apesome/Netape/releases',
      'https://cnb.cool/apesome/Netape/-/releases',
    ));
    assert.equal(entry.signature, signature);
  }
});

test('CNB update manifest rejects an absent signature or an external package', () => {
  const bytes = JSON.stringify(original);
  assert.throws(() => cnbUpdateManifest(bytes, 'v1.0.4', 'windows-x86_64', new Set([installer, msi])));
  assert.throws(() => cnbUpdateManifest(bytes.replace('github.com', 'example.org'), 'v1.0.4', 'windows-x86_64', names));
});

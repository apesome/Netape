import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { validateBundle, validateUnixTargets, mergeCatalog, publishedPluginArtifact } from '../scripts/unix-release.mjs';

test('Linux can be published without macOS, but both Linux architectures must belong to the batch', () => {
  const linux = ['x86_64-unknown-linux-gnu', 'aarch64-unknown-linux-gnu'];
  const macos = ['x86_64-apple-darwin', 'aarch64-apple-darwin'];
  assert.doesNotThrow(() => validateUnixTargets('linux', linux));
  assert.doesNotThrow(() => validateUnixTargets('macos', macos));
  assert.throws(() => validateUnixTargets('linux', [linux[0], linux[0]]), /platform builds/);
  assert.throws(() => validateUnixTargets('linux', [linux[0], macos[1]]), /platform builds/);
});

test('platform publisher rejects changed files, traversal and wrong provenance', () => {
  const dir = mkdtempSync(join(tmpdir(), 'netape-unix-test-'));
  const bytes = Buffer.from('installer fixture');
  const commit = 'a'.repeat(40);
  const name = 'Netape_1.0.0_macos_arm64.dmg';
  const manifest = { version: '1.0.0', target: 'aarch64-apple-darwin', commit, assets: [{ name, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }] };
  const save = () => writeFileSync(join(dir, 'build.json'), JSON.stringify(manifest));
  try {
    writeFileSync(join(dir, name), bytes); save();
    assert.equal(validateBundle(dir, '1.0.0', commit).target, manifest.target);
    assert.throws(() => validateBundle(dir, '1.0.0', 'b'.repeat(40)), /provenance/);
    writeFileSync(join(dir, name), 'altered');
    assert.throws(() => validateBundle(dir, '1.0.0', commit), /checksum/);
    manifest.assets[0].name = '../secret'; save();
    assert.throws(() => validateBundle(dir, '1.0.0', commit), /Unexpected/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('catalog expansion preserves Windows and rejects changing an existing target or version', () => {
  const windows = { sha256: 'old' }, mac = { sha256: 'new' };
  const current = { plugins: [{ id: 'ftp', version: '1.1.0', platforms: { 'x86_64-pc-windows-gnu': windows } }] };
  const addition = { plugins: [{ id: 'ftp', version: '1.1.0', platforms: { 'aarch64-apple-darwin': mac } }] };
  const merged = mergeCatalog(current, addition);
  assert.deepEqual(merged.plugins[0].platforms['x86_64-pc-windows-gnu'], windows);
  assert.equal(current.plugins[0].platforms['aarch64-apple-darwin'], undefined);
  assert.deepEqual(mergeCatalog(merged, addition), merged);
  addition.plugins[0].platforms['aarch64-apple-darwin'] = { sha256: 'different' };
  assert.throws(() => mergeCatalog(merged, addition), /Immutable/);
  addition.plugins[0].version = '1.2.0';
  assert.throws(() => mergeCatalog(current, addition), /version conflict/);
});

test('SMB platform can be added without disturbing the published Windows package', () => {
  const target = 'x86_64-unknown-linux-gnu';
  const current = { plugins: [{ id: 'smb', version: '1.1.0', platforms: { 'x86_64-pc-windows-gnu': { sha256: 'windows' } } }] };
  const addition = { plugins: [{ id: 'smb', version: '1.1.0', platforms: { [target]: { sha256: 'linux' } } }] };
  assert.deepEqual(mergeCatalog(current, addition).plugins[0].platforms, {
    'x86_64-pc-windows-gnu': { sha256: 'windows' },
    [target]: { sha256: 'linux' },
  });
});

test('reuses previously published plugin bytes only with a matching checksum asset', () => {
  const name = 'netape-ftp-1.1.0-aarch64-apple-darwin.tar.gz';
  const sha256 = '1'.repeat(64);
  const artifact = { url: 'https://github.com/example/package', archive: 'tar.gz', sha256: '2'.repeat(64), size: 128 };
  const checksum = createHash('sha256').update(`${sha256}  ${name}\n`).digest('hex');
  const archive = { name, digest: `sha256:${sha256}`, size: 256, state: 'uploaded' };
  const sidecar = { name: `${name}.sha256`, digest: `sha256:${checksum}`, state: 'uploaded' };
  assert.deepEqual(publishedPluginArtifact(artifact, name, [archive, sidecar]), { ...artifact, sha256, size: 256 });
  assert.equal(publishedPluginArtifact(artifact, name, []), null);
  assert.throws(() => publishedPluginArtifact(artifact, name, [archive]), /Invalid published/);
  assert.throws(() => publishedPluginArtifact(artifact, name, [archive, { ...sidecar, digest: 'wrong' }]), /Invalid published/);
});

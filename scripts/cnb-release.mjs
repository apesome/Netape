import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, openAsBlob } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateAppUpdateManifest } from './app-update-release.mjs';

const githubRepo = 'apesome/Netape';
const cnbRepo = 'apesome/Netape';
const cnbApi = 'https://api.cnb.cool';
const cnbWeb = 'https://cnb.cool';
const cnbRemote = `${cnbWeb}/${cnbRepo}`;
const stableTag = /^v\d+\.\d+\.\d+$/;
const manifestPattern = /^netape-update-([a-z]+-[a-z0-9_]+)\.json$/;

export function cnbUpdateManifest(bytes, tag, platform, assetNames) {
  validateAppUpdateManifest(bytes, githubRepo, tag, platform, assetNames);
  const manifest = JSON.parse(bytes);
  const githubBase = `https://github.com/${githubRepo}/releases/download/${tag}/`;
  const cnbBase = `${cnbWeb}/${cnbRepo}/-/releases/download/${tag}/`;
  for (const entry of Object.values(manifest.platforms)) {
    entry.url = cnbBase + entry.url.slice(githubBase.length);
  }
  return Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
}

function gh(args) {
  return execFileSync(process.env.GH_PATH || 'gh', args, {
    encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();
}

function refAt(remote, tag) {
  const out = execFileSync('git', ['ls-remote', '--tags', remote, `refs/tags/${tag}`, `refs/tags/${tag}^{}`], {
    encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    timeout: 30_000,
  }).trim();
  const entries = new Map(out.split('\n').filter(Boolean).map(line => line.trim().split('\t').reverse()));
  return entries.get(`refs/tags/${tag}^{}`) ?? entries.get(`refs/tags/${tag}`);
}

function syncCnbTag(tag, githubSha) {
  const cnbSha = refAt(cnbRemote, tag);
  if (githubSha === cnbSha) return;
  if (cnbSha) throw new Error(`CNB tag ${tag} points to another commit`);

  const token = process.env.CNB_GIT_TOKEN?.trim();
  if (!token) throw new Error(`Set CNB_GIT_TOKEN or push ${tag} to ${cnbRemote} before mirroring`);
  const tagRef = `refs/tags/${tag}`;
  const localSha = execFileSync('git', ['rev-parse', '--verify', `${tagRef}^{commit}`], {
    encoding: 'utf8', windowsHide: true,
  }).trim();
  if (localSha !== githubSha) throw new Error(`Checked out tag ${tag} does not match GitHub`);

  const authorization = Buffer.from(`cnb:${token}`).toString('base64');
  execFileSync('git', ['-c', 'credential.helper=', '-c', 'http.followRedirects=false',
    '--config-env', `http.${cnbRemote}.extraHeader=NETAPE_CNB_GIT_AUTH`,
    'push', cnbRemote, `${tagRef}:${tagRef}`], {
    windowsHide: true, stdio: 'inherit', timeout: 120_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', NETAPE_CNB_GIT_AUTH: `Authorization: Basic ${authorization}` },
  });
  if (refAt(cnbRemote, tag) !== githubSha) throw new Error(`Could not verify the new CNB tag ${tag}`);
}

async function api(token, method, path, body, allowMissing = false) {
  const url = new URL(path, cnbApi);
  if (url.origin !== cnbApi || url.username || url.password) {
    throw new Error('Unexpected CNB API address');
  }
  const response = await fetch(url, {
    method, redirect: 'error', signal: AbortSignal.timeout(30_000),
    headers: {
      authorization: `Bearer ${token}`, accept: 'application/vnd.cnb.api+json',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (allowMissing && response.status === 404) return null;
  if (!response.ok) throw new Error(`CNB ${method} ${url.pathname.split('/asset-upload-confirmation/')[0]}: HTTP ${response.status}`);
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

async function upload(token, id, name, blob) {
  const path = `/${cnbRepo}/-/releases/${id}/asset-upload-url`;
  const { upload_url, verify_url } = await api(token, 'POST', path, {
    asset_name: name, size: blob.size, overwrite: true,
  });
  if (typeof verify_url !== 'string' || new URL(upload_url).protocol !== 'https:') {
    throw new Error('CNB did not return valid upload addresses');
  }
  const response = await fetch(upload_url, {
    method: 'PUT', body: blob, redirect: 'error', signal: AbortSignal.timeout(8 * 60_000),
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error(`CNB upload of ${name}: HTTP ${response.status}`);
  await api(token, 'POST', verify_url);
  console.log(`Uploaded ${name}`);
}

async function sha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function verifyPublished(tag, manifests, assets, latest) {
  const releaseBase = `${cnbWeb}/${cnbRepo}/-/releases`;
  for (const [name, bytes] of manifests) {
    const address = latest ? `${releaseBase}/latest/download/${name}` : `${releaseBase}/download/${tag}/${name}`;
    const response = await fetch(address, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok || !bytes.equals(Buffer.from(await response.arrayBuffer()))) {
      throw new Error(`Public CNB updater manifest did not match ${name} (HTTP ${response.status})`);
    }
  }
  const installers = assets.filter(({ name }) => /\.(exe|msi|dmg|deb|AppImage|app\.tar\.gz)$/.test(name));
  for (const { name, size } of installers) {
    const address = `${releaseBase}/download/${tag}/${encodeURIComponent(name)}`;
    const response = await fetch(address, {
      headers: { Range: 'bytes=0-0' }, signal: AbortSignal.timeout(30_000),
    });
    const validSize = response.status === 206
      ? response.headers.get('content-range')?.endsWith(`/${size}`)
      : response.status === 200 && Number(response.headers.get('content-length')) === size;
    await response.body?.cancel();
    if (!validSize) throw new Error(`Public CNB installer check failed for ${name} (HTTP ${response.status})`);
  }
  console.log(`Verified ${installers.length} public installers and ${manifests.size} update manifests`);
}

async function publish(tag, token) {
  const lookup = tag === 'latest' ? 'latest' : `tags/${tag}`;
  const release = JSON.parse(gh(['api', `repos/${githubRepo}/releases/${lookup}`]));
  tag = release.tag_name;
  if (!stableTag.test(tag) || release.draft || release.prerelease) throw new Error('Expected a published stable release');
  const githubSha = refAt(`https://github.com/${githubRepo}.git`, tag);
  if (!githubSha) throw new Error(`GitHub does not have the published tag ${tag}`);
  syncCnbTag(tag, githubSha);
  const assets = JSON.parse(gh(['api', '--paginate', '--slurp', `repos/${githubRepo}/releases/${release.id}/assets?per_page=100`])).flat()
    .filter(asset => asset.state === 'uploaded');
  if (assets.some(({ name }) => !/^[\w.-]+$/.test(name) || name === '.' || name === '..')) {
    throw new Error('Unexpected GitHub release asset filename');
  }
  const names = new Set(assets.map(asset => asset.name));
  const directory = await mkdtemp(join(tmpdir(), 'netape-cnb-'));
  try {
    const manifests = new Map();
    for (const asset of assets.filter(({ name }) => manifestPattern.test(name))) {
      const bytes = gh(['release', 'download', tag, '--repo', githubRepo, '--pattern', asset.name, '--output', '-']);
      manifests.set(asset.name, cnbUpdateManifest(bytes, tag, asset.name.match(manifestPattern)[1], names));
    }
    if (!manifests.has('netape-update-windows-x86_64.json')) throw new Error('The Windows updater manifest is missing');
    const root = `/${cnbRepo}/-/releases`;
    const existing = await api(token, 'GET', `${root}/tags/${tag}`, undefined, true);
    const target = existing ?? await api(token, 'POST', root, {
      tag_name: tag, target_commitish: githubSha, name: release.name || `Netape ${tag}`,
      body: `${release.body || ''}\n\nGitHub Release: ${release.html_url}`, draft: true, make_latest: 'false',
    });
    if (!target?.id) throw new Error('CNB did not return a release ID');
    for (const asset of assets) {
      if (manifests.has(asset.name)) continue;
      const file = join(directory, asset.name);
      gh(['release', 'download', tag, '--repo', githubRepo, '--pattern', asset.name, '--output', file]);
      try {
        const blob = await openAsBlob(file);
        if (blob.size !== asset.size || (asset.digest && asset.digest !== `sha256:${await sha256(file)}`)) {
          throw new Error(`GitHub download did not match ${asset.name}`);
        }
        await upload(token, target.id, asset.name, blob);
      } finally {
        await rm(file, { force: true });
      }
    }
    for (const [name, bytes] of manifests) {
      await upload(token, target.id, name, new Blob([bytes]));
    }
    const latest = gh(['api', `repos/${githubRepo}/releases/latest`, '--jq', '.tag_name']);
    await api(token, 'PATCH', `${root}/${target.id}`, { draft: false, ...(latest === tag ? { make_latest: 'true' } : {}) });
    await verifyPublished(tag, manifests, assets, latest === tag);
    console.log(`Published ${cnbWeb}/${cnbRepo}/-/releases/tag/${tag}`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const tag = process.argv[2] ?? 'latest';
    if (tag !== 'latest' && !stableTag.test(tag)) throw new Error('Provide a stable version tag or latest');
    const token = process.env.CNB_TOKEN?.trim();
    if (!token) throw new Error('Set the GitHub Actions CNB_TOKEN secret before mirroring');
    await publish(tag, token);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

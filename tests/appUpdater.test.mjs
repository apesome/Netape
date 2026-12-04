import assert from "node:assert/strict";
import test from "node:test";
import { setLang } from "../src/i18n/index.ts";

const update = (rid, version = "1.0.8") => ({ rid, currentVersion: "1.0.7", version, rawJson: {} });

async function mockUpdater(t, { releases, failedDownloads = [] }) {
  const checks = [];
  const downloads = [];
  const installs = [];
  t.after(() => { delete globalThis.window; });
  globalThis.window = { __TAURI_INTERNALS__: {
    transformCallback: () => 1,
    async invoke(command, args) {
      if (command === "app_update_supported") return true;
      if (command === "app_update_check") {
        checks.push(args.source);
        const release = releases[args.source];
        if (release instanceof Error) throw release;
        return release;
      }
      if (command === "plugin:updater|download") {
        downloads.push(args.rid);
        if (failedDownloads.includes(args.rid)) throw new Error("download failed");
        return args.rid + 100;
      }
      if (command === "plugin:updater|install") {
        installs.push(args);
        return;
      }
      if (command === "plugin:resources|close" || command === "plugin:process|restart") return;
      assert.fail(`Unexpected command: ${command}`);
    },
  } };
  const updater = await import(`../src/appUpdater.ts?${encodeURIComponent(t.fullName)}`);
  return { ...updater, checks, downloads, installs };
}

test("Chinese uses the CNB package first; other languages keep GitHub first", async t => {
  const { checks, downloads, checkAppUpdate, downloadAppUpdate } = await mockUpdater(t, {
    releases: { cnb: update(1), github: update(2) },
  });
  setLang("zh_CN");
  assert.equal(await checkAppUpdate(), "1.0.8");
  assert.deepEqual(checks, ["cnb"]);
  // Changing the language after a check must also change the download source.
  setLang("en");
  await downloadAppUpdate();
  assert.deepEqual(checks, ["cnb", "github"]);
  assert.deepEqual(downloads, [2]);
});

test("a stale or unreachable CNB mirror does not hide a GitHub update", async t => {
  const cases = [null, new Error("CNB unavailable")];
  for (const cnb of cases) await t.test(String(cnb), async subtest => {
    const { checks, checkAppUpdate } = await mockUpdater(subtest, { releases: { cnb, github: update(3) } });
    setLang("zh_CN");
    assert.equal(await checkAppUpdate(), "1.0.8");
    assert.deepEqual(checks, ["cnb", "github"]);
  });
});

test("an installer failure tries the other source for the same release and installs that verified resource", async t => {
  const { checks, downloads, installs, checkAppUpdate, downloadAppUpdate, installAppUpdate } = await mockUpdater(t, {
    releases: { cnb: update(4), github: update(5) },
    failedDownloads: [4],
  });
  setLang("zh_CN");
  await checkAppUpdate();
  await downloadAppUpdate();
  await installAppUpdate();
  assert.deepEqual(checks, ["cnb", "github"]);
  assert.deepEqual(downloads, [4, 5]);
  assert.deepEqual(installs, [{ updateRid: 5, bytesRid: 105 }]);
});

test("fallback does not substitute a different release during download", async t => {
  const { checks, downloads, checkAppUpdate, downloadAppUpdate } = await mockUpdater(t, {
    releases: { cnb: update(6), github: update(7, "1.0.9") },
    failedDownloads: [6],
  });
  setLang("zh_CN");
  await checkAppUpdate();
  assert.equal(await downloadAppUpdate(), false);
  assert.deepEqual(checks, ["cnb", "github"]);
  assert.deepEqual(downloads, [6]);
});

// Run inside ego-browser nodejs, with the Netape demo open on port 1420.
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const space = await taskSpace(globalThis.netapeCaptureSpace ?? "Netape documentation screenshots");
const page = (await space.pages())[0];
console.log("Screenshot task space:", space.spaceId);
const settled = () => page.evaluate(() => document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
const click = (selector, index = 0) => page.evaluate(({ selector, index }) => {
  const element = [...document.querySelectorAll(selector)].filter(el => el.getBoundingClientRect().width)[index];
  if (!element) throw new Error(`Missing visible element: ${selector} #${index}`);
  element.click();
}, { selector, index });
const wait = selector => page.waitForSelector(selector, { timeout: 10000 });

for (const lang of globalThis.netapeCaptureLanguages ?? ["en", "zh_CN", "de", "ja"]) {
  const output = new URL(`./${lang}/`, import.meta.url);
  await mkdir(output, { recursive: true });
  const shot = async (name, dialogSelector) => {
    await wait(dialogSelector ?? ".netape-app");
    await settled();
    const clip = await page.evaluate(selector => {
      const { x, y, width, height } = document.querySelector(".netape-app").getBoundingClientRect();
      if (selector) {
        const dialog = document.querySelector(selector).getBoundingClientRect();
        const dx = dialog.x + dialog.width / 2 - (x + width / 2);
        const dy = dialog.y + dialog.height / 2 - (y + height / 2);
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
          throw new Error(`Dialog is off center by ${dx}px, ${dy}px: ${selector}`);
        }
      }
      return { x: Math.max(x, 0), y: Math.max(y, 0), width, height, scale: 1 };
    }, dialogSelector ?? null);
    const metrics = await page.cdp("Page.getLayoutMetrics");
    const zoom = metrics.cssVisualViewport.zoom ?? 1;
    const { data } = await page.cdp("Page.captureScreenshot", { format: "png", clip: {
      x: clip.x * zoom, y: clip.y * zoom, width: clip.width * zoom, height: clip.height * zoom, scale: 1 / zoom,
    }, captureBeyondViewport: true });
    await writeFile(new URL(`${name}.png`, output), Buffer.from(data, "base64"));
    console.log(lang, name);
  };
  await page.cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1080, deviceScaleFactor: 1, mobile: false });
  await page.goto(`http://127.0.0.1:1420/docs/screenshots/demo.html?lang=${lang}`);
  await wait('[data-host-order-id="web"]');
  await shot("overview");
  for (const [layout, name, selector] of [
    ["Fence", "home-split", '.sidebar [data-host-order-id="web"]'],
    ["Grid", "home-grid", ".welcome-group-card"],
  ]) {
    await page.goto(`http://127.0.0.1:1420/docs/screenshots/demo.html?lang=${lang}&layout=${layout}`);
    await wait(selector);
    await shot(name);
    if (layout === "Grid") {
      await click('.welcome-group-card[data-host-order-id="production"]');
      await wait('.welcome-host-card[data-host-order-id="bastion"]');
      const hostCount = await page.evaluate(() => document.querySelectorAll(".welcome-host-card").length);
      if (hostCount !== 12) throw new Error(`Expected 12 grid hosts, got ${hostCount}`);
      await shot("home-grid-group");
    }
  }
  if (globalThis.netapeCaptureHomeOnly) continue;
  await page.goto(`http://127.0.0.1:1420/docs/screenshots/demo.html?lang=${lang}`);
  await wait('[data-host-order-id="web"]');
  await page.dblclick('[data-host-order-id="web"]', { label: "Connect to demo host" });
  await wait(".xterm");
  await wait(".tab-status-dot--green");
  await wait(".sb-right .sb-action:nth-of-type(4)");
  await new Promise(resolve => setTimeout(resolve, 1100));
  await click(".sb-right .sb-action", 1);
  await wait(".sysbar-close");
  await new Promise(resolve => setTimeout(resolve, 350));
  await shot("monitor");
  // Opening AI replaces the monitor drawer.
  await click(".sb-right .sb-action", 3);
  await wait(".ai-send-button");
  const prompts = {
    en: "Summarize this service status and suggest how to check the logs.",
    zh_CN: "总结这个服务的运行状态，并告诉我怎么查看最近日志。",
    de: "Fasse den Dienststatus zusammen und zeige, wie ich die Logs prüfe.",
    ja: "サービスの状態を要約し、最近のログを確認する方法を教えてください。",
  };
  await page.fill(".ai-composer textarea", prompts[lang]);
  await click(".ai-send-button");
  await wait(".ai-token-usage");
  await shot("terminal-ai");
  await click(".tbaction", 0);
  await wait(".sftp-view");
  await shot("transfer");
  await click('.tab[data-tabid]:has(.tab-close)');
  await click(".tbaction", 1);
  await wait(".note-drawer-slot");
  await page.evaluate(() => document.querySelector(".note-drawer-slot .note-collapsed-bar")?.click());
  await wait(".note-drawer-slot .tree-label");
  await page.evaluate(() => {
    const title = [...document.querySelectorAll(".note-drawer-slot *")].find(el => el.children.length === 0 && /Deployment runbook|部署手册|Bereitstellungshandbuch|デプロイ手順/.test(el.textContent));
    title?.click();
  });
  await shot("notes");
  await click(".tbaction", 1);
  await click(".tbaction", 2);
  await wait(".settings-nav-item");
  for (const [name, index] of [["about", 8], ["plugins", 7], ["keys", 5], ["highlight", 6]]) {
    await click(".settings-nav-item", index);
    await new Promise(resolve => setTimeout(resolve, 450));
    await shot(name, ".dialog-settings");
  }
  await click(".dialog-settings .dialog-x");
  await page.goto(`http://127.0.0.1:1420/docs/screenshots/demo.html?lang=${lang}`);
  await wait('[data-host-order-id="web"]');
  await page.evaluate(() => {
    const host = document.querySelector('[data-host-order-id="web"]');
    const { x, y } = host.getBoundingClientRect();
    host.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, button: 2, clientX: x + 8, clientY: y + 8 }));
  });
  await wait(".ctx-item");
  await page.evaluate(() => [...document.querySelectorAll(".ctx-item")].at(-1).click());
  await wait(".host-nav-item");
  await page.evaluate(() => [...document.querySelectorAll(".host-nav-item")].find(el => /tunnel|隧道|トンネル/i.test(el.textContent)).click());
  await shot("tunnels", ".dialog:has(.host-nav)");
}

console.log(fileURLToPath(new URL("./", import.meta.url)));

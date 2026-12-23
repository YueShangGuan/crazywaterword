import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cw-notify-browser-"));
process.env.CW_DATA_DIR = directory;
process.env.CW_CONFIG_PACK = path.join(directory, "config.json");
process.env.CW_RESOURCE_AUTO_UPDATE = "0";
fs.writeFileSync(process.env.CW_CONFIG_PACK, "[]");
const { saveStore } = await import("../src/accounts.mjs");
const { createConsole } = await import("../src/server.mjs");
const { loadNotifySettings } = await import("../src/notify.mjs");

saveStore({
  version: 1,
  activeId: "a",
  accounts: [
    {
      id: "a",
      label: "通知验收账号",
      url: "wss://fixture.invalid",
      login: {},
      automation: { enabled: false, autoStart: false, paused: true },
    },
  ],
});

const output = path.resolve("output/notify-client");
fs.mkdirSync(output, { recursive: true });
const webhookRequests = [];
const app = createConsole({
  port: 0,
  protocol: {},
  notifyFetcher: async (url, init) => {
    webhookRequests.push({ url, body: JSON.parse(init.body) });
    return { ok: true, status: 200 };
  },
});
let browser;
try {
  const base = await app.listen();
  const executablePath = [
    process.env.CW_BROWSER_TEST_EXECUTABLE,
    chromium.executablePath(),
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  ].find((file) => file && fs.existsSync(file));
  assert(
    executablePath,
    "未找到浏览器；可设置 CW_BROWSER_TEST_EXECUTABLE 或运行 npx playwright-core install chromium",
  );
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1080 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  const requests = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) =>
    requests.push({ url: request.url(), method: request.method() }),
  );
  await page.goto(base);
  await page
    .locator("#account-picker-title")
    .filter({ hasText: "通知验收账号" })
    .waitFor();
  await page.locator('#tabs [data-tab="account"]').click();
  await page.locator("#accounts .account-card").first().waitFor();

  // 弹窗和 React 表单都按需加载，打开账号页本身不发通知请求。
  assert.equal(
    requests.filter((row) => row.url.includes("/api/notify-settings")).length,
    0,
  );
  assert.equal(
    requests.filter((row) => row.url.includes("/ui/chunks/notify-settings-"))
      .length,
    0,
  );
  await page.locator("#account-notify-open").click();
  const dialog = page.locator("#account-notify-dialog");
  await dialog.waitFor({ state: "visible" });
  await page.locator('[data-react-page="notify-settings"]').waitFor();
  const state = page.locator("#notify-settings-state");
  await state.filter({ hasText: "尚未配置 Webhook，不会发送提醒" }).waitFor();
  assert.equal(await page.locator("#notify-settings-test").isDisabled(), true);
  assert.equal(
    requests.filter((row) => row.url.includes("/ui/chunks/notify-settings-"))
      .length,
    1,
  );
  const posts = () =>
    requests.filter(
      (row) =>
        row.method === "POST" && row.url.endsWith("/api/notify-settings"),
    ).length;

  // 非法地址在客户端拒绝，不发保存请求。
  await page.locator("#notify-webhook-url").fill("ftp://invalid");
  await page.locator("#notify-settings-save").click();
  await state.filter({ hasText: "Webhook 地址必须" }).waitFor();
  assert.equal(posts(), 0);

  // 保存企微格式、关闭一个事件后，测试通知才可用。
  await page.locator("#notify-webhook-url").fill("https://example.invalid/hook");
  await page.locator("#notify-webhook-format").selectOption("wecom");
  assert.equal(
    await page.locator("#notify-event-recovered").getAttribute("aria-checked"),
    "true",
  );
  await page.locator("#notify-event-recovered").click();
  assert.equal(
    await page.locator("#notify-event-recovered").getAttribute("aria-checked"),
    "false",
  );
  await page.locator("#notify-settings-save").click();
  await state.filter({ hasText: "设置已保存，将用于后续提醒事件" }).waitFor();
  assert.equal(posts(), 1);
  const saved = loadNotifySettings();
  assert.equal(saved.webhookUrl, "https://example.invalid/hook");
  assert.equal(saved.webhookFormat, "wecom");
  assert.equal(saved.events.recovered, false);
  assert.equal(saved.events.kicked, true);
  assert.equal(webhookRequests.length, 0, "保存设置不能发送通知");

  await page.locator("#notify-settings-test").click();
  await state.filter({ hasText: "测试通知已发送，请检查接收端是否收到" }).waitFor();
  assert.equal(webhookRequests.length, 1);
  assert.equal(webhookRequests[0].url, "https://example.invalid/hook");
  assert.deepEqual(webhookRequests[0].body, {
    msgtype: "text",
    text: { content: "疯狂水世界控制台\n这是一条测试通知。" },
  });

  await page.screenshot({
    path: path.join(output, "notify-desktop.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(
    await page.evaluate(() => {
      const current = document.getElementById("account-notify-dialog");
      return (
        document.documentElement.scrollWidth <= innerWidth &&
        !!current &&
        current.scrollWidth <= current.clientWidth
      );
    }),
    true,
    "手机宽度下消息提醒不能横向溢出",
  );
  await page.screenshot({
    path: path.join(output, "notify-mobile.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.setViewportSize({ width: 1440, height: 1080 });

  // 关闭再打开会重新读取已保存设置。
  await page.locator("#account-notify-close").click();
  await dialog.waitFor({ state: "hidden" });
  await page.locator("#account-notify-open").click();
  await dialog.waitFor({ state: "visible" });
  await state.filter({ hasText: "使用已保存的设置" }).waitFor();
  assert.equal(
    await page.locator("#notify-webhook-url").inputValue(),
    "https://example.invalid/hook",
  );
  assert.equal(
    await page.locator("#notify-webhook-format").inputValue(),
    "wecom",
  );
  assert.equal(
    await page.locator("#notify-event-recovered").getAttribute("aria-checked"),
    "false",
  );
  assert.deepEqual(errors, []);
  console.log("消息提醒浏览器验收通过；截图：output/notify-client");
} finally {
  await browser?.close();
  await app.close();
  fs.rmSync(directory, { recursive: true, force: true });
}

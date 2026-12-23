import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './accounts.mjs';

export const notifyEvents = [
  ['kicked', '账号被顶号'],
  ['credential', '登录凭证失效'],
  ['disconnect', '掉线后重连失败'],
  ['recovered', '掉线后已恢复'],
  ['taskFailing', '自动任务连续失败'],
  ['loopError', '挂机异常停止'],
].map(([key, label]) => ({ key, label }));

export const webhookFormats = [
  { value: 'generic', label: '通用 JSON' },
  { value: 'wecom', label: '企业微信 / 钉钉' },
  { value: 'feishu', label: '飞书' },
];

export const NOTIFY_COOLDOWN_MS = 30 * 60 * 1000;

export const notifySettingsPath = () => path.join(DATA_DIR, 'notify.json');

export function defaultNotifySettings() {
  return {
    webhookUrl: '',
    webhookFormat: 'generic',
    events: Object.fromEntries(notifyEvents.map(({ key }) => [key, true])),
  };
}

function validWebhook(url) {
  if (url === '') return true;
  try {
    return ['http:', 'https:'].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

export function normalizeNotifySettings(saved) {
  const result = defaultNotifySettings();
  if (!saved || typeof saved !== 'object') return result;
  if (typeof saved.webhookUrl === 'string' && validWebhook(saved.webhookUrl)) {
    result.webhookUrl = saved.webhookUrl.trim();
  }
  if (webhookFormats.some(format => format.value === saved.webhookFormat)) {
    result.webhookFormat = saved.webhookFormat;
  }
  for (const { key } of notifyEvents) {
    if (typeof saved.events?.[key] === 'boolean') result.events[key] = saved.events[key];
  }
  return result;
}

export function parseNotifySettings(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('无效的通知设置');
  const webhookUrl = typeof input.webhookUrl === 'string' ? input.webhookUrl.trim() : '';
  if (!validWebhook(webhookUrl)) throw new Error('Webhook 地址必须以 http:// 或 https:// 开头');
  if (!webhookFormats.some(format => format.value === input.webhookFormat)) throw new Error('无效的 Webhook 格式');
  const events = {};
  for (const { key } of notifyEvents) {
    if (typeof input.events?.[key] !== 'boolean') throw new Error('无效的通知事件设置');
    events[key] = input.events[key];
  }
  return { webhookUrl, webhookFormat: input.webhookFormat, events };
}

export function loadNotifySettings() {
  try {
    return normalizeNotifySettings(JSON.parse(fs.readFileSync(notifySettingsPath(), 'utf8')));
  } catch {
    return defaultNotifySettings();
  }
}

export function saveNotifySettings(settings) {
  const file = notifySettingsPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

export function webhookBody(format, { title, message, event, account, time }) {
  const text = title + '\n' + message;
  if (format === 'wecom') return { msgtype: 'text', text: { content: text } };
  if (format === 'feishu') return { msg_type: 'text', content: { text } };
  return { title, message, event, account, time };
}

export function evaluateTaskFailureStreaks(previous, results, threshold = 5) {
  const streak = new Map();
  const alerts = [];
  for (const entry of results) {
    if (entry.skipped || entry.ok !== false) continue;
    const id = entry.key || entry.label || entry.title || entry.step?.label || '自动任务';
    const count = (previous.get(id) ?? 0) + 1;
    streak.set(id, count);
    if (count === threshold) {
      alerts.push({
        label: entry.label || entry.title || id,
        count,
        error: entry.error || '未返回原因',
      });
    }
  }
  return { streak, alerts };
}

async function runWebhook(url, body, fetcher) {
  const response = await fetcher(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error('Webhook 返回 ' + response.status);
  // 企业微信、钉钉和飞书在 HTTP 200 中返回业务错误码；只检查带格式标记的消息。
  if ((body.msgtype || body.msg_type) && typeof response.json === 'function') {
    let data;
    try {
      data = await response.json();
    } catch {
      return;
    }
    if (!data || typeof data !== 'object') return;
    const code = data.errcode ?? data.code;
    if (code !== undefined && code !== null && Number(code) !== 0) {
      throw new Error('Webhook 返回业务错误：' + (data.errmsg || data.msg || String(code)));
    }
  }
}

export function createNotifier({
  getSettings = loadNotifySettings,
  fetcher = fetch,
  now = Date.now,
  onError = () => {},
} = {}) {
  const sent = new Map();

  async function deliver(payload, settings, { report = true } = {}) {
    try {
      await runWebhook(settings.webhookUrl, webhookBody(settings.webhookFormat, payload), fetcher);
      return { failures: [] };
    } catch (error) {
      const detail = String(error?.message || error);
      const failure = 'Webhook：' + (settings.webhookUrl
        ? detail.split(settings.webhookUrl).join('（地址已隐藏）')
        : detail);
      // 通知失败只记录日志，绝不能抛给挂机任务或连接恢复流程。
      if (report) {
        try { onError(failure); } catch { /* A logging callback cannot break delivery. */ }
      }
      return { failures: [failure] };
    }
  }

  return {
    // 同一账号的同一事件 30 分钟内只发一次，避免反复掉线时刷屏。
    async send(event, account, title, message) {
      let settings;
      try {
        settings = getSettings();
      } catch (error) {
        const failure = '读取通知设置失败：' + (error?.message || String(error));
        try { onError(failure); } catch { /* Logging is an observer. */ }
        return { failures: [failure] };
      }
      if (!settings.webhookUrl) return { skipped: 'noWebhook' };
      if (settings.events?.[event] !== true) return { skipped: 'disabled' };
      const key = event + '|' + account;
      const at = now();
      if (at - (sent.get(key) ?? -Infinity) < NOTIFY_COOLDOWN_MS) return { skipped: 'cooldown' };
      sent.set(key, at);
      return deliver({ title, message, event, account, time: new Date(at).toISOString() }, settings);
    },
    async test() {
      const settings = getSettings();
      if (!settings.webhookUrl) throw new Error('请先保存 Webhook 地址');
      return deliver({
        title: '疯狂水世界控制台',
        message: '这是一条测试通知。',
        event: 'test',
        account: null,
        time: new Date(now()).toISOString(),
      }, settings, { report: false });
    },
  };
}

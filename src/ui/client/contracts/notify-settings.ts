import { isRecord } from "./login-settings";

export interface NotifySettings {
  webhookUrl: string;
  webhookFormat: string;
  events: Record<string, boolean>;
}

export interface NotifyEventOption {
  key: string;
  label: string;
}

export interface NotifyFormatOption {
  value: string;
  label: string;
}

export interface NotifySettingsResponse {
  settings: NotifySettings;
  events: NotifyEventOption[];
  formats: NotifyFormatOption[];
}

function parseOptions(
  value: unknown,
  keyName: "key" | "value",
): Array<{ key: string; value: string; label: string }> | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const options: Array<{ key: string; value: string; label: string }> = [];
  for (const row of value) {
    if (!isRecord(row)) return null;
    const key = row[keyName];
    if (
      typeof key !== "string" ||
      key.trim() === "" ||
      typeof row.label !== "string" ||
      row.label.trim() === ""
    )
      return null;
    if (options.some((option) => option.key === key)) return null;
    options.push({ key, value: key, label: row.label });
  }
  return options;
}

// Treat HTTP payloads as unknown until the contract has been checked.
export function parseNotifySettingsResponse(
  value: unknown,
): NotifySettingsResponse {
  if (!isRecord(value) || !isRecord(value.settings))
    throw new Error("消息提醒设置响应格式无效");
  const events = parseOptions(value.events, "key");
  const formats = parseOptions(value.formats, "value");
  const settings = value.settings;
  const eventValues = settings.events;
  if (
    !events ||
    !formats ||
    typeof settings.webhookUrl !== "string" ||
    typeof settings.webhookFormat !== "string" ||
    !formats.some((format) => format.value === settings.webhookFormat) ||
    !isRecord(eventValues) ||
    events.some((event) => typeof eventValues[event.key] !== "boolean")
  )
    throw new Error("消息提醒设置响应格式无效");
  return {
    settings: {
      webhookUrl: settings.webhookUrl,
      webhookFormat: settings.webhookFormat,
      events: Object.fromEntries(
        events.map((event) => [event.key, eventValues[event.key] === true]),
      ),
    },
    events: events.map(({ key, label }) => ({ key, label })),
    formats: formats.map(({ value, label }) => ({ value, label })),
  };
}

export function validateNotifySettings(settings: NotifySettings): string {
  const url = settings.webhookUrl.trim();
  if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
        return "Webhook 地址必须以 http:// 或 https:// 开头";
    } catch {
      return "请输入有效的 Webhook 地址";
    }
  }
  if (
    Object.values(settings.events).some(
      (enabled) => typeof enabled !== "boolean",
    )
  )
    return "消息提醒事件设置无效";
  return "";
}

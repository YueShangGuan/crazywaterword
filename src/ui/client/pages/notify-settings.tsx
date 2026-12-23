import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Button } from "../../button";
import { Card, CardContent, CardHeader, CardTitle } from "../../card";
import { Input } from "../../input";
import { NativeSelect } from "../../native-select";
import { Switch } from "../../switch";
import {
  type NotifySettings,
  type NotifySettingsResponse,
  validateNotifySettings,
} from "../contracts/notify-settings";
import { createNotifyApi } from "../lib/api";
import styles from "./notify-settings.module.css";

type Notice = { text: string; kind: "" | "success" | "error" };

function NotifySettingsPage() {
  const [loaded, setLoaded] = useState<NotifySettingsResponse | null>(null);
  const [draft, setDraft] = useState<NotifySettings | null>(null);
  const [notice, setNotice] = useState<Notice>({
    text: "正在载入消息提醒设置…",
    kind: "",
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [reload, setReload] = useState(0);
  const savingLock = useRef(false);
  const testingLock = useRef(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: The retry token restarts a failed read.
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setNotice({ text: "正在载入消息提醒设置…", kind: "" });
    void createNotifyApi()
      .load(controller.signal)
      .then((response) => {
        if (controller.signal.aborted) return;
        setLoaded(response);
        setDraft(response.settings);
        setNotice({
          text: response.settings.webhookUrl
            ? "使用已保存的设置"
            : "尚未配置 Webhook，不会发送提醒",
          kind: response.settings.webhookUrl ? "success" : "",
        });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setNotice({
            text: error instanceof Error ? error.message : "载入失败，请重试",
            kind: "error",
          });
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => {
      controller.abort();
      setLoading(false);
    };
  }, [reload]);

  const dirty =
    !!loaded &&
    !!draft &&
    JSON.stringify(draft) !== JSON.stringify(loaded.settings);
  const busy = saving || testing;

  function edit(update: (value: NotifySettings) => NotifySettings) {
    if (!draft || busy) return;
    setDraft(update(draft));
    setNotice({ text: "有未保存修改", kind: "" });
  }
  function reset() {
    if (!loaded || busy) return;
    setDraft(loaded.settings);
    setNotice({
      text: loaded.settings.webhookUrl
        ? "已恢复为上次保存的设置"
        : "尚未配置 Webhook，不会发送提醒",
      kind: "",
    });
  }
  function reloadSettings() {
    if (busy) return;
    setLoaded(null);
    setDraft(null);
    setReload((value) => value + 1);
  }
  async function save() {
    if (!draft || busy || savingLock.current) return;
    const invalid = validateNotifySettings(draft);
    if (invalid) {
      setNotice({ text: invalid, kind: "error" });
      return;
    }
    savingLock.current = true;
    setSaving(true);
    try {
      const response = await createNotifyApi().save({
        ...draft,
        webhookUrl: draft.webhookUrl.trim(),
      });
      setLoaded(response);
      setDraft(response.settings);
      setNotice({
        text: response.settings.webhookUrl
          ? "设置已保存，将用于后续提醒事件"
          : "已保存，Webhook 地址为空，不会发送提醒",
        kind: "success",
      });
    } catch (error) {
      setNotice({
        text: error instanceof Error ? error.message : "保存失败，请重试",
        kind: "error",
      });
    } finally {
      savingLock.current = false;
      setSaving(false);
    }
  }
  async function test() {
    if (!loaded || busy || testingLock.current) return;
    if (!loaded.settings.webhookUrl) {
      setNotice({ text: "请先填写并保存 Webhook 地址", kind: "error" });
      return;
    }
    if (dirty) {
      setNotice({ text: "请先保存修改，再发送测试通知", kind: "error" });
      return;
    }
    testingLock.current = true;
    setTesting(true);
    setNotice({ text: "正在发送测试通知…", kind: "" });
    try {
      await createNotifyApi().test();
      setNotice({
        text: "测试通知已发送，请检查接收端是否收到",
        kind: "success",
      });
    } catch (error) {
      setNotice({
        text: error instanceof Error ? error.message : "测试通知发送失败",
        kind: "error",
      });
    } finally {
      testingLock.current = false;
      setTesting(false);
    }
  }

  return (
    <div
      className={styles.page}
      data-react-page="notify-settings"
      data-dirty={dirty}
    >
      <p className={`dim ${styles.intro}`}>
        通过 Webhook 将异常和恢复情况发送到企业微信群机器人、钉钉、飞书或通用
        JSON 接口。设置对所有账号生效；同一账号的同一事件 30
        分钟内只提醒一次。Webhook 地址只保存在本机，不会写入账号导出文件。
      </p>
      <p
        id="notify-settings-state"
        className={styles.status}
        role="status"
        aria-live="polite"
        data-kind={notice.kind}
      >
        {notice.text}
      </p>
      {!draft || !loaded ? (
        <div aria-busy={loading}>
          {loading ? (
            <span className="dim">正在载入…</span>
          ) : (
            <Button
              id="notify-settings-reload"
              type="button"
              variant="outline"
              onClick={reloadSettings}
            >
              重新载入
            </Button>
          )}
        </div>
      ) : (
        <>
          <form
            id="notify-settings-form"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <fieldset
              disabled={busy}
              className="m-0 min-w-0 border-0 p-0"
              aria-label="消息提醒设置"
            >
              <Card>
                <CardHeader>
                  <CardTitle>Webhook 地址</CardTitle>
                  <p className="dim">
                    留空表示不发送提醒。企业微信群机器人地址通常以
                    https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key= 开头。
                  </p>
                </CardHeader>
                <CardContent>
                  <div className={styles.fields}>
                    <label
                      className={styles.field}
                      htmlFor="notify-webhook-url"
                    >
                      <span>Webhook 地址</span>
                      <Input
                        id="notify-webhook-url"
                        type="url"
                        inputMode="url"
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..."
                        value={draft.webhookUrl}
                        onChange={(event) =>
                          edit((value) => ({
                            ...value,
                            webhookUrl: event.target.value,
                          }))
                        }
                      />
                    </label>
                    <label
                      className={`${styles.field} ${styles.formatField}`}
                      htmlFor="notify-webhook-format"
                    >
                      <span>消息格式</span>
                      <NativeSelect
                        id="notify-webhook-format"
                        value={draft.webhookFormat}
                        onChange={(event) =>
                          edit((value) => ({
                            ...value,
                            webhookFormat: event.target.value,
                          }))
                        }
                      >
                        {loaded.formats.map((format) => (
                          <option key={format.value} value={format.value}>
                            {format.label}
                          </option>
                        ))}
                      </NativeSelect>
                    </label>
                  </div>
                </CardContent>
              </Card>
              <Card className="mt-4">
                <CardHeader>
                  <CardTitle>提醒事件</CardTitle>
                  <p className="dim">
                    只有已开启的事件会发送通知。测试通知不受这些开关影响。
                  </p>
                </CardHeader>
                <CardContent>
                  <fieldset
                    className={`${styles.events} m-0 min-w-0 border-0 p-0`}
                    aria-label="提醒事件开关"
                  >
                    {loaded.events.map((option) => (
                      <div className={styles.event} key={option.key}>
                        <span>{option.label}</span>
                        <Switch
                          id={`notify-event-${option.key}`}
                          data-notify-event={option.key}
                          aria-label={option.label}
                          checked={draft.events[option.key] === true}
                          onCheckedChange={(checked) =>
                            edit((value) => ({
                              ...value,
                              events: {
                                ...value.events,
                                [option.key]: checked,
                              },
                            }))
                          }
                        />
                      </div>
                    ))}
                  </fieldset>
                </CardContent>
              </Card>
              <div className={`${styles.actions} mt-4`}>
                <Button
                  id="notify-settings-save"
                  type="submit"
                  disabled={!dirty || busy}
                >
                  {saving ? "正在保存…" : "保存设置"}
                </Button>
                <Button
                  id="notify-settings-test"
                  type="button"
                  variant="outline"
                  disabled={
                    testing || saving || dirty || !loaded.settings.webhookUrl
                  }
                  onClick={() => void test()}
                >
                  {testing ? "正在发送…" : "发送测试通知"}
                </Button>
                <Button
                  id="notify-settings-reset"
                  type="button"
                  variant="outline"
                  disabled={!dirty || busy}
                  onClick={reset}
                >
                  还原本地修改
                </Button>
                <Button
                  id="notify-settings-reload"
                  type="button"
                  variant="ghost"
                  disabled={busy}
                  onClick={reloadSettings}
                >
                  重新载入
                </Button>
              </div>
            </fieldset>
          </form>
          <p className={`dim ${styles.note}`}>
            保存后建议发送一条测试通知。测试失败通常是地址、密钥或网络问题；账号
            的 Webhook 地址不会出现在运行日志与导出文件中。
          </p>
        </>
      )}
    </div>
  );
}

export interface NotifySettingsMount {
  unmount(): void;
}

export function mountNotifySettings(host: HTMLElement): NotifySettingsMount {
  const root = createRoot(host);
  root.render(
    <StrictMode>
      <NotifySettingsPage />
    </StrictMode>,
  );
  return { unmount: () => root.unmount() };
}

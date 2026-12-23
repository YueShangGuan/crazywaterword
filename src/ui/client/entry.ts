import { getConsoleStore } from "./lib/console-store";
import type { LoginSettingsMount } from "./pages/login-settings";
import type { NotifySettingsMount } from "./pages/notify-settings";

customElements.define(
  "cw-select",
  class extends HTMLElement {
    private unmount?: () => void;

    async connectedCallback() {
      const source = this.querySelector("select");
      if (!source) return;
      try {
        const { mountChoiceSelect } = await import(
          "./components/choice-select"
        );
        if (this.isConnected && !this.unmount)
          this.unmount = mountChoiceSelect(this, source);
      } catch {
        // The original form control stays usable if a client chunk cannot load.
        source.hidden = false;
      }
    }

    disconnectedCallback() {
      this.unmount?.();
      this.unmount = undefined;
    }
  },
);

function lazyPage(
  id: string,
  page: string,
  title: string,
  mount: (host: HTMLElement) => Promise<void>,
) {
  const element = document.getElementById(id);
  if (!element) return;
  const host = element;
  const store = getConsoleStore();
  let loading = false;
  const load = async () => {
    if (loading || store.getState().view.page !== page) return;
    loading = true;
    host.textContent = `正在载入${title}…`;
    try {
      await mount(host);
      unsubscribe();
    } catch {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.textContent = `载入失败，重试${title}`;
      retry.onclick = load;
      host.replaceChildren(retry);
    } finally {
      loading = false;
    }
  };
  const unsubscribe = store.subscribe((state, previous) => {
    if (state.view.page !== previous.view.page) void load();
  });
  void load();
}

lazyPage("daily-tasks-root", "dailies", "日常任务", async (host) =>
  (await import("./pages/daily-tasks")).mountDailyTasks(host),
);
lazyPage("chat-root", "chat", "聊天", async (host) =>
  (await import("./pages/chat")).mountChat(host),
);
lazyPage("items-root", "heroes", "装备|徽章|补给", async (host) =>
  (await import("./pages/items")).mountItems(host),
);
lazyPage("shops-root", "shops", "商店", async (host) =>
  (await import("./pages/shops")).mountShops(host),
);
lazyPage("season-preview-root", "season-preview", "赛季预览", async (host) =>
  (await import("./pages/season-preview")).mountSeasonPreview(host),
);

const hostElement = document.getElementById("login-settings-root");
const dialogElement = document.getElementById("account-login-dialog");
const titleElement = document.getElementById("account-login-title");
const closeElement = document.getElementById("account-login-close");

if (
  hostElement &&
  dialogElement instanceof HTMLDialogElement &&
  titleElement &&
  closeElement
) {
  const host = hostElement;
  const dialog = dialogElement;
  const title = titleElement;
  const close = closeElement;
  const store = getConsoleStore();
  let mounted: LoginSettingsMount | undefined;
  let loading = false;
  let disposed = false;
  const active = () => dialog.open && !document.hidden;
  const account = () => store.getState().view.loginSettingsAccountId;

  async function update() {
    if (disposed) return;
    const state = store.getState();
    const id = account();
    const selected = id ? state.accountsById[id] : null;
    host.dataset.account = id ?? "";
    if (selected && state.view.page === "account") {
      title.textContent = `${selected.label || selected.lastSeen?.nickname || selected.title || "账号"} · 登录设置`;
      if (!dialog.open) {
        dialog.showModal();
        close.focus();
      }
    } else if (dialog.open) {
      dialog.close();
    }
    if (mounted) {
      mounted.update(account(), active());
      return;
    }
    if (!active() || loading) return;
    loading = true;
    try {
      // Keep React, Radix and Day.js off the overview page's initial JS path.
      const { mountLoginSettings } = await import("./pages/login-settings");
      if (!disposed) mounted = mountLoginSettings(host, account(), active());
    } catch {
      if (disposed) return;
      const message = document.createElement("p");
      message.setAttribute("role", "alert");
      message.textContent = "登录设置加载失败，请重试；更新程序后请刷新网页。";
      const retry = document.createElement("button");
      retry.type = "button";
      retry.textContent = "重新加载页面组件";
      retry.addEventListener("click", () => {
        void update();
      });
      host.replaceChildren(message, retry);
    } finally {
      loading = false;
    }
  }

  const unsubscribe = store.subscribe((state, previous) => {
    if (
      state.view.loginSettingsAccountId !==
        previous.view.loginSettingsAccountId ||
      state.accountsById !== previous.accountsById ||
      state.view.page !== previous.view.page
    )
      void update();
  });
  const closeSettings = () =>
    store.getState().actions.setView({ loginSettingsAccountId: null });
  close.addEventListener("click", closeSettings);
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeSettings();
  });
  dialog.addEventListener("close", () => {
    // A previous close event can arrive after another account has been opened.
    if (!dialog.open)
      store.getState().actions.setView({ loginSettingsAccountId: null });
  });
  document.addEventListener("visibilitychange", update);
  window.addEventListener("pagehide", (event) => {
    if (event.persisted) return;
    disposed = true;
    unsubscribe();
    document.removeEventListener("visibilitychange", update);
    mounted?.unmount();
  });
  void update();
}

const notifyOpenElement = document.getElementById("account-notify-open");
const notifyDialogElement = document.getElementById("account-notify-dialog");
const notifyCloseElement = document.getElementById("account-notify-close");
const notifyHostElement = document.getElementById("notify-settings-root");

if (
  notifyOpenElement &&
  notifyDialogElement instanceof HTMLDialogElement &&
  notifyCloseElement &&
  notifyHostElement
) {
  const notifyHost = notifyHostElement;
  const notifyDialog = notifyDialogElement;
  let notifyMounted: NotifySettingsMount | undefined;
  let notifyLoading = false;
  let notifyDisposed = false;

  const showNotifyLoading = () => {
    const message = document.createElement("p");
    message.className = "dim";
    message.setAttribute("role", "status");
    message.textContent = "正在载入消息提醒设置…";
    notifyHost.replaceChildren(message);
  };

  async function openNotifySettings() {
    if (!notifyDialog.open) {
      notifyDialog.showModal();
      notifyCloseElement?.focus();
    }
    if (notifyMounted || notifyLoading || notifyDisposed) return;
    notifyLoading = true;
    showNotifyLoading();
    try {
      // Keep the dialog and its settings code off the overview's initial path.
      const { mountNotifySettings } = await import("./pages/notify-settings");
      if (notifyDisposed || !notifyDialog.open) return;
      notifyMounted = mountNotifySettings(notifyHost);
    } catch {
      if (notifyDisposed) return;
      const message = document.createElement("p");
      message.setAttribute("role", "alert");
      message.textContent =
        "消息提醒设置加载失败，请重试；更新程序后请刷新网页。";
      const retry = document.createElement("button");
      retry.type = "button";
      retry.textContent = "重新加载页面组件";
      retry.addEventListener("click", () => {
        notifyHost.replaceChildren();
        void openNotifySettings();
      });
      notifyHost.replaceChildren(message, retry);
    } finally {
      notifyLoading = false;
    }
  }

  const closeNotifySettings = () => {
    if (notifyDialog.open) notifyDialog.close();
  };
  notifyOpenElement.addEventListener("click", () => {
    void openNotifySettings();
  });
  notifyCloseElement.addEventListener("click", closeNotifySettings);
  notifyDialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeNotifySettings();
  });
  notifyDialog.addEventListener("close", () => {
    if (notifyMounted) {
      notifyMounted.unmount();
      notifyMounted = undefined;
    }
  });
  window.addEventListener("pagehide", (event) => {
    if (event.persisted) return;
    notifyDisposed = true;
    notifyMounted?.unmount();
    notifyMounted = undefined;
  });
}

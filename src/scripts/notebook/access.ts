import {
  client,
  configured,
  getTabValue,
  rpc,
  setTabValue,
  watchSession,
} from "@/lib/polar-client";
import { bindLogin, find } from "@/lib/polar-dom";

class Notebook extends HTMLElement {
  private lifetime?: AbortController;
  private session?: AbortController;

  disconnectedCallback() {
    this.lifetime?.abort();
    this.session?.abort();
  }

  connectedCallback() {
    if (this.lifetime && !this.lifetime.signal.aborted) return;
    const { signal } = (this.lifetime = new AbortController());
    const gate = find<HTMLElement>(this, "[data-gate]");
    const panel = find<HTMLElement>(this, "[data-workspace]");
    const pristine = panel.cloneNode(true) as HTMLElement;
    const status = find(this, "[data-access]");
    const login = find<HTMLButtonElement>(this, "[data-enter]");
    const logout = find<HTMLButtonElement>(this, "[data-switch]");
    const open = bindLogin(this, signal);
    const trial = this.querySelector<HTMLButtonElement>("[data-trial]");
    const signOut = async () => {
      const { error } = await (await client()).auth.signOut({ scope: "local" });
      if (error) window.alert("退出失败，请重试。");
    };
    login.addEventListener("click", open, { signal });
    logout.addEventListener("click", signOut, { signal });
    let active: string | null | undefined;
    const start = async (user: string | null, local = false) => {
      if (user === active && !local) return;
      active = user;
      this.session?.abort();
      const session = (this.session = new AbortController());
      const view = pristine.cloneNode(true) as HTMLElement;
      find(this, "[data-workspace]").replaceWith(view);
      gate.hidden = false;
      login.hidden = !!user || !configured;
      logout.hidden = !user;
      if (!user && !local) {
        status.textContent = configured
          ? "请使用获得写作权限的账号登录。"
          : "写作服务尚未连接。";
        if (getTabValue("polar:oauth-result") === "failure") {
          status.textContent = "登录未完成，请重试。";
          setTabValue("polar:oauth-result", null);
        }
        if (trial) status.textContent += " 试写内容仅存此浏览器，无法发布。";
        return;
      }
      try {
        if (
          !local &&
          !(await rpc<boolean>("polar_can_write", {}, session.signal))
        ) {
          if (!session.signal.aborted)
            status.textContent = "当前账号没有写作权限。";
          return;
        }
        const { mount } = await import("./workspace");
        if (session.signal.aborted) return;
        find<HTMLButtonElement>(view, "[data-exit]").onclick = local
          ? () => location.reload()
          : signOut;
        gate.hidden = true;
        view.hidden = false;
        await mount(view, user, session.signal);
      } catch {
        if (!session.signal.aborted) {
          view.hidden = true;
          gate.hidden = false;
          status.textContent =
            "无法打开手稿，请检查网络、浏览器存储和写作授权后刷新。";
        }
      }
    };
    trial?.addEventListener("click", () => void start(null, true), { signal });
    if (configured)
      watchSession(signal, session => void start(session?.user.id ?? null));
    else void start(null);
  }
}
if (!customElements.get("polar-notebook"))
  customElements.define("polar-notebook", Notebook);

import { find, node, button } from "@/lib/polar-dom";
import { blank, notebookStore, type RecordData } from "./store";
import { createEditor } from "./editor";

const formatDate = (value: string) =>
  new Date(value).toLocaleString("zh-CN", {
    dateStyle: "medium",
    timeStyle: "short",
  });
const tagsOf = (tags: string) => [
  ...new Set(
    tags
      .split(/[,，、]/)
      .map(tag => tag.trim())
      .filter(Boolean)
  ),
];
function measure(body: string) {
  const text = body.replace(/!\[[^\]]*\]\([^)]*\)/g, "");
  const chinese = text.match(/[\p{Script=Han}]/gu)?.length ?? 0;
  const other = text.match(/[A-Za-z0-9]+/g)?.length ?? 0;
  return {
    words: chinese + other,
    minutes: Math.max(1, Math.ceil(chinese / 400 + other / 220)),
  };
}

export async function mount(
  root: HTMLElement,
  user: string | null,
  signal: AbortSignal
) {
  const store = notebookStore(user, signal);
  const el = <T extends HTMLElement = HTMLElement>(name: string) =>
    find<T>(root, "[data-" + name + "]");
  const click = (name: string, run: () => unknown) =>
    (el<HTMLButtonElement>(name).onclick = () => void task(run));
  const sheet = el("sheet"),
    library = el("library"),
    saved = el("saved"),
    message = el("message");
  const title = el<HTMLTextAreaElement>("title"),
    tags = el<HTMLInputElement>("tags");
  const region = el<HTMLSelectElement>("region"),
    kind = el<HTMLSelectElement>("kind");
  const description = el<HTMLTextAreaElement>("description");
  const dialog = el<HTMLDialogElement>("dialog");
  const report = (text: string) => {
    message.textContent = text;
  };
  const editor = createEditor(root, store, signal, () => changed(true), report);
  let record = blank();
  let dirty = false;
  let timer = 0;
  let saving: Promise<void> | undefined;
  let editing = false;
  let changedAt = 0;
  let preview = false;
  let working = false;
  let conflict = false;
  let filter = "draft";
  let pendingCache = Promise.resolve();
  el("mode").textContent = user ? "云端手稿" : "试写 · 仅存此浏览器";
  el("exit").textContent = user ? "退出登录" : "结束试写";
  async function task(run: () => unknown) {
    if (working) return;
    working = true;
    report("");
    try {
      await run();
    } catch (error) {
      report(error instanceof Error ? error.message : "操作失败，请重试。");
    } finally {
      working = false;
    }
  }
  function question(
    heading: string,
    body: string | HTMLElement,
    label: string
  ) {
    find(root, "#nb-dialog-title").textContent = heading;
    el("body").replaceChildren(body);
    el("confirm").textContent = label;
    dialog.returnValue = "";
    dialog.showModal();
    return new Promise<boolean>(resolve => {
      dialog.onclose = () => resolve(dialog.returnValue === "yes");
      el("close").onclick = () => dialog.close();
      el("confirm").onclick = () => dialog.close("yes");
    });
  }
  function stats() {
    title.style.height = "auto";
    title.style.height = title.scrollHeight + "px";
    const { words, minutes } = measure(record.content.body);
    record.content.words = words;
    el("count").textContent = words + " 字 · 约 " + minutes + " 分钟";
    root
      .querySelectorAll<HTMLElement>("[data-glyph]")
      .forEach(g => (g.hidden = g.dataset.glyph !== region.value));
    el("publish").hidden = kind.value !== "draft";
    el("publish").textContent = record.content.published ? "更新文章" : "发布";
    el("withdraw").hidden = !record.content.published;
    kind.disabled = !!record.content.path;
    el("date").textContent = new Date().toLocaleDateString("zh-CN", {
      year: "numeric",
      month: "long",
      day: "numeric",
    });
  }
  function changed(bodyChanged = false) {
    if (!editing || preview || signal.aborted) return;
    const content = record.content;
    if (bodyChanged) content.body = editor.markdown();
    if (!record.revision) history.replaceState(null, "", "#" + record.id);
    Object.assign(content, {
      title: title.value,
      description: description.value,
      region: region.value,
      tags: tags.value,
      kind: kind.value,
    });
    stats();
    dirty = true;
    changedAt++;
    record.updated = new Date().toISOString();
    saved.textContent = "正在保存…";
    cache();
    clearTimeout(timer);
    timer = window.setTimeout(() => void flush().catch(() => {}), 1500);
  }
  function cache() {
    const snapshot = structuredClone(record);
    pendingCache = pendingCache
      .then(() => store.cache(snapshot))
      .catch(() => {
        saved.textContent = "浏览器暂存失败，请立即保存或导出。";
      });
  }
  async function flush() {
    clearTimeout(timer);
    if (saving) await saving;
    if (!dirty || signal.aborted) return;
    if (conflict) throw Error("检测到其他版本，请先保存为副本。");
    saving = (async () => {
      while (dirty && !signal.aborted) {
        const seq = changedAt;
        const snapshot = structuredClone(record);
        try {
          await pendingCache;
          const revision = await store.save(snapshot);
          if (signal.aborted) return;
          record.revision = revision;
          if (changedAt === seq) {
            dirty = false;
            await store.clear(snapshot.id);
            if (changedAt === seq)
              saved.textContent = user ? "已保存到云端" : "已保存在此浏览器";
          } else cache();
        } catch (error) {
          conflict =
            (error as { code?: string }).code === "PT409" ||
            (error as Error).message === "conflict";
          saved.textContent = conflict
            ? "另一处已有更新，请另存为副本。"
            : "保存未完成，请重试或导出。";
          el("save").textContent = conflict ? "另存为副本" : "重试保存";
          throw Error(saved.textContent);
        }
      }
    })();
    try {
      await saving;
    } finally {
      saving = undefined;
    }
  }
  function focus(value: boolean) {
    root.classList.toggle("nb-focused", value);
    el("focus").textContent = value ? "退出专注" : "专注";
  }
  function showPreview(value: boolean) {
    preview = value;
    root.classList.toggle("nb-preview", value);
    editor.setPreview(value);
    title.readOnly = value;
    region.disabled = value;
    kind.disabled = value || !!record.content.path;
    el("preview").textContent = value ? "继续编辑" : "预览";
    el("fields").hidden = true;
    el("details").setAttribute("aria-expanded", "false");
  }
  function show(next: RecordData) {
    editing = false;
    conflict = false;
    dirty = false;
    record = next;
    library.hidden = true;
    sheet.hidden = false;
    focus(false);
    showPreview(false);
    title.value = record.content.title;
    region.value = record.content.region;
    tags.value = record.content.tags;
    description.value = record.content.description;
    kind.value = record.content.kind;
    editor.load(record.content.body);
    stats();
    saved.textContent = record.revision ? "已保存" : "";
    el("save").textContent = "保存";
    editing = true;
    history.replaceState(null, "", record.revision ? "#" + record.id : "#new");
    window.scrollTo(0, 0);
    if (!title.value) title.focus({ preventScroll: true });
  }
  async function open(id: string) {
    const next = await store.read(id);
    if (signal.aborted) return;
    const cached = await store.pending(id);
    show(cached ?? next);
    history.replaceState(null, "", "#" + id);
    if (cached) {
      dirty = true;
      await flush();
    }
  }
  async function shelf() {
    await flush();
    const rows = (await store.list()).sort((a, b) =>
      b.updated.localeCompare(a.updated)
    );
    if (signal.aborted) return;
    focus(false);
    editing = false;
    sheet.hidden = true;
    library.hidden = false;
    history.replaceState(null, "", "#shelf");
    const list = el("list");
    list.replaceChildren();
    el("existing").hidden = filter !== "published" || !user;
    root
      .querySelectorAll<HTMLElement>("[data-filter]")
      .forEach(item =>
        item.setAttribute(
          "aria-pressed",
          String(item.dataset.filter === filter)
        )
      );
    root
      .querySelectorAll<HTMLElement>("[data-import]")
      .forEach(
        item =>
          (item.closest("li")!.hidden = rows.some(
            r => r.path === item.dataset.import
          ))
      );
    for (const row of rows) {
      if (
        (row.trashed ? "trash" : row.published ? "published" : row.kind) !==
        filter
      )
        continue;
      const li = node("li");
      const link = button(
        (row.trashed ? "恢复 · " : "") + (row.title || "无标题"),
        () =>
          void task(async () => {
            await open(row.id);
            if (record.content.trashed) {
              record.content.trashed = false;
              changed();
              await flush();
            }
          })
      );
      li.append(
        link,
        node("time", formatDate(row.updated) + " · " + row.words + " 字")
      );
      list.append(li);
    }
    if (!list.childElementCount)
      list.append(
        node(
          "li",
          filter === "published" && !user
            ? "试写模式不连接 GitHub。"
            : "这里还没有记录。"
        )
      );
  }
  root.querySelectorAll<HTMLElement>("[data-filter]").forEach(
    item =>
      (item.onclick = () =>
        void task(async () => {
          filter = item.dataset.filter!;
          await shelf();
        }))
  );
  root.querySelectorAll<HTMLElement>("[data-import]").forEach(
    item =>
      (item.onclick = () =>
        void task(async () => {
          const next = blank();
          next.content.path = item.dataset.import;
          const data = await store.post("open", next);
          Object.assign(next.content, data);
          show(next);
          changed();
          await flush();
        }))
  );
  for (const control of [title, tags, description, kind, region])
    control.oninput = () => changed();
  title.onkeydown = event => {
    if (event.key === "Enter") {
      event.preventDefault();
      editor.focus();
    }
  };
  root.querySelectorAll<HTMLElement>("[data-tag]").forEach(
    item =>
      (item.onclick = () => {
        tags.value = tagsOf(tags.value + "," + item.dataset.tag).join("，");
        changed();
      })
  );
  click("details", () => {
    el("fields").hidden = !el("fields").hidden;
    el("details").setAttribute("aria-expanded", String(!el("fields").hidden));
  });
  click("shelf", shelf);
  click("new", async () => {
    await flush();
    show(blank());
  });
  click("focus", () => focus(!root.classList.contains("nb-focused")));
  click("preview", () => showPreview(!preview));
  click("save", async () => {
    if (conflict) {
      const old = record.id;
      const copy = blank();
      Object.assign(copy.content, record.content, {
        path: undefined,
        sha: undefined,
        published: false,
        title: record.content.title + " · 副本",
      });
      show(copy);
      changed();
      await flush();
      await store.clear(old);
    } else {
      if (!dirty && !record.revision) changed();
      await flush();
    }
    el("save").textContent = "保存";
  });
  click("history", async () => {
    await flush();
    const versions = await store.versions(record.id);
    if (!versions.length)
      return report("保存下一次修改后，这里就会出现历史版本。");
    const select = node("select");
    select.setAttribute("aria-label", "历史版本");
    for (const v of versions)
      select.add(
        new Option(
          formatDate(v.updated) + " · " + (v.title || "无标题"),
          String(v.revision)
        )
      );
    if (!(await question("恢复历史版本", select, "恢复"))) return;
    const content = await store.restore(record.id, Number(select.value));
    if (!content) throw Error("该版本已过期。");
    const { path, sha, published } = record.content;
    show({
      ...record,
      content: { ...content, path, sha, published, trashed: false },
    });
    changed();
    await flush();
  });
  click("trash", async () => {
    if (record.content.published) return report("请先撤回已发布的文章。");
    if (
      !(await question("移入回收站？", "稍后可在「我的手稿」中恢复。", "移入"))
    )
      return;
    record.content.trashed = true;
    changed();
    await shelf();
  });
  click("export", () => {
    const url = URL.createObjectURL(
      new Blob(["# " + record.content.title + "\n\n" + record.content.body], {
        type: "text/markdown",
      })
    );
    const link = node("a");
    link.href = url;
    link.download = (record.content.title || "未命名手稿") + ".md";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    if (record.content.body.includes("/images/notebook/"))
      report("已导出 Markdown 文本。图片文件需要单独保存。");
  });
  async function release(action: "publish" | "withdraw") {
    if (!user)
      return report("本地试写仅支持保存与导出。登录并取得写作权限后才能发布。");
    if (editor.busy()) throw Error("请等待图片上传完成。");
    if (
      action === "publish" &&
      (!record.content.title.trim() || !record.content.body.trim())
    )
      throw Error("请填写标题和正文。");
    await flush();
    const target = await store.post("target", record);
    if (!target.ready)
      throw Error("GitHub 写入授权尚未配置，手稿仍保存在云端。");
    const publish = action === "publish";
    const label = publish ? "确认发布" : "确认撤回";
    const detail =
      "《" +
      record.content.title +
      "》 · " +
      region.selectedOptions[0].text +
      " · GitHub / " +
      target.branch +
      (publish
        ? "。正文与引用的图片会写入公开仓库。"
        : "。文章会从网站下架，Git 历史仍可访问。");
    if (!(await question(label, detail, label))) return;
    sheet.inert = true;
    try {
      const result = await store.post(action, record);
      Object.assign(record.content, result);
      showPreview(false);
      dirty = true;
      changedAt++;
      cache();
      stats();
      await flush();
      report(
        "GitHub 已提交至 " +
          result.branch +
          "，" +
          (result.branch === "main" ? "等待网站构建。" : "仅更新预览分支。")
      );
    } finally {
      sheet.inert = false;
    }
  }
  click("publish", () => release("publish"));
  click("withdraw", () => release("withdraw"));
  window.addEventListener("online", () => void task(flush), { signal });
  window.addEventListener(
    "beforeunload",
    event => {
      if (dirty || editor.busy()) {
        event.preventDefault();
      }
    },
    { signal }
  );
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.hidden && dirty) void flush().catch(() => {});
    },
    { signal }
  );
  document.addEventListener(
    "keydown",
    event => {
      if (dialog.open) return;
      if (event.key === "Escape") focus(false);
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        el("save").click();
      }
    },
    { signal }
  );
  signal.addEventListener("abort", () => {
    clearTimeout(timer);
    dialog.close();
  });
  const hash = location.hash.slice(1);
  if (hash === "shelf") await shelf();
  else if (/^[a-f0-9-]{36}$/.test(hash)) await task(() => open(hash));
  else show(blank());
}

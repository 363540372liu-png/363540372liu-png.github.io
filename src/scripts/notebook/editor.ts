import { EditorState } from "@tiptap/pm/state";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "@tiptap/markdown";
import Image from "@tiptap/extension-image";
import { TableKit } from "@tiptap/extension-table";
import Placeholder from "@tiptap/extension-placeholder";
import Mathematics from "@tiptap/extension-mathematics";
import "katex/dist/katex.min.css";
import {
  createElement,
  Bold,
  Italic,
  Heading2,
  Heading3,
  Quote,
  List,
  ListOrdered,
  Link,
  ImagePlus,
  CodeXml,
  Table2,
  Sigma,
  Undo2,
  Redo2,
  FileCode2,
  TableRowsSplit,
  TableColumnsSplit,
  TableCellsMerge,
} from "lucide";
import { find } from "@/lib/polar-dom";
import type { notebookStore } from "./store";

export function createEditor(
  root: HTMLElement,
  store: ReturnType<typeof notebookStore>,
  signal: AbortSignal,
  changed: () => void,
  report: (message: string) => void
) {
  const element = find<HTMLElement>(root, "[data-editor]");
  const tools = find<HTMLElement>(root, "[data-tools]");
  const selection = find<HTMLElement>(root, "[data-selection]");
  const source = find<HTMLTextAreaElement>(root, "[data-source]");
  const file = find<HTMLInputElement>(root, "[data-file]");
  const assets = new Map<string, string>();
  let generation = 0;
  let preview = false;
  let picking = false;
  const photo = Image.extend({
    addNodeView() {
      return ({ node }) => {
        const dom = document.createElement("img");
        const src = String(node.attrs.src);
        const local = src.match(
          /^\/images\/notebook\/([a-f0-9-]{36}\.(?:png|jpg|webp))$/
        );
        dom.alt = node.attrs.alt || "文章配图";
        dom.referrerPolicy = "no-referrer";
        if (local) {
          if (assets.has(src)) dom.src = assets.get(src)!;
          else
            void store
              .imageBlob(local[1])
              .then(blob => {
                if (signal.aborted) return;
                if (blob && !assets.has(src))
                  assets.set(src, URL.createObjectURL(blob));
                dom.src = assets.get(src) ?? src;
              })
              .catch(() => {
                dom.alt = "图片暂时无法加载";
              });
        } else if (/^https:\/\/|^\/(?!\/)/.test(src)) dom.src = src;
        return { dom };
      };
    },
  });
  async function insert(files: File[]) {
    if (picking || preview || !source.hidden) return;
    const current = generation;
    picking = true;
    try {
      for (const item of files) {
        const src = await store.image(item);
        if (signal.aborted || generation !== current) return;
        editor.chain().focus().setImage({ src, alt: "配图" }).run();
      }
    } catch (error) {
      report((error as Error).message);
    } finally {
      picking = false;
    }
  }
  const editor = new Editor({
    element,
    extensions: [
      StarterKit.configure({ link: { openOnClick: false }, underline: false }),
      Markdown,
      photo,
      TableKit,
      Mathematics.configure({
        katexOptions: { trust: false, throwOnError: false },
        blockOptions: {
          onClick(node, pos) {
            if (preview) return;
            const latex = prompt("编辑 LaTeX 公式", node.attrs.latex);
            if (latex)
              editor.chain().focus().updateBlockMath({ pos, latex }).run();
          },
        },
      }),
      Placeholder.configure({ placeholder: "从这里写下第一句话……" }),
    ],
    editorProps: {
      attributes: {
        id: "article",
        class: "app-prose",
        role: "textbox",
        "aria-label": "正文",
        "aria-multiline": "true",
      },
      handlePaste(_, event) {
        const images = Array.from(event.clipboardData?.files ?? []).filter(f =>
          f.type.startsWith("image/")
        );
        if (!images.length) return false;
        void insert(images);
        return true;
      },
      handleDrop(_, event) {
        const files = Array.from(event.dataTransfer?.files ?? []);
        if (!files.length) return false;
        void insert(files);
        return true;
      },
    },
    onUpdate: () => {
      source.value = editor.getMarkdown();
      changed();
    },
  });
  file.onchange = () => {
    void insert(Array.from(file.files ?? []));
    file.value = "";
  };
  const markdown = () => (source.hidden ? editor.getMarkdown() : source.value);
  function load(body: string) {
    generation++;
    source.value = body;
    editor.commands.setContent(body, {
      contentType: "markdown",
      emitUpdate: false,
    });
    // Undo history belongs to one manuscript only.
    const { doc, plugins } = editor.state;
    editor.view.updateState(EditorState.create({ doc, plugins }));
  }
  function toggleCode() {
    if (!source.hidden) load(source.value);
    source.hidden = !source.hidden;
    element.hidden = !source.hidden;
    tools.classList.toggle("nb-code", !source.hidden);
    selection.hidden = true;
    if (!source.hidden) source.focus();
    else editor.commands.focus();
  }
  source.oninput = changed;
  function action(
    title: string,
    icon: typeof Bold,
    run: () => unknown,
    inline = false
  ) {
    const button = document.createElement("button");
    button.title = title;
    button.setAttribute("aria-label", title);
    button.append(
      createElement(icon, { width: 18, height: 18, "stroke-width": 1.65 })
    );
    button.onmousedown = e => e.preventDefault();
    button.onclick = () => run();
    tools.append(button);
    if (inline) {
      const copy = button.cloneNode(true) as HTMLButtonElement;
      copy.onmousedown = button.onmousedown;
      copy.onclick = button.onclick;
      selection.append(copy);
    }
    return button;
  }
  const chain = () => editor.chain().focus();
  action("撤销", Undo2, () => chain().undo().run());
  action("重做", Redo2, () => chain().redo().run());
  action("二级标题", Heading2, () => chain().toggleHeading({ level: 2 }).run());
  action("三级标题", Heading3, () => chain().toggleHeading({ level: 3 }).run());
  action("粗体", Bold, () => chain().toggleBold().run(), true);
  action("斜体", Italic, () => chain().toggleItalic().run(), true);
  action("引用", Quote, () => chain().toggleBlockquote().run(), true);
  action("无序列表", List, () => chain().toggleBulletList().run());
  action("有序列表", ListOrdered, () => chain().toggleOrderedList().run());
  action(
    "链接",
    Link,
    () => {
      const href = prompt(
        "输入网址，留空移除链接",
        editor.getAttributes("link").href ?? "https://"
      );
      if (href === null) return;
      if (!href) return chain().extendMarkRange("link").unsetLink().run();
      if (!/^https?:\/\//i.test(href))
        return report("链接须以 https:// 或 http:// 开头。");
      return chain().extendMarkRange("link").setLink({ href }).run();
    },
    true
  );
  action("插入图片", ImagePlus, () => file.click());
  action("代码块", CodeXml, () => chain().toggleCodeBlock().run());
  action("插入公式", Sigma, () => {
    const latex = prompt("输入 LaTeX 公式", "E = mc^2");
    if (latex) chain().insertBlockMath({ latex }).run();
  });
  action("插入表格", Table2, () =>
    chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
  );
  const tableTools = [
    action("在下方增加一行", TableRowsSplit, () => chain().addRowAfter().run()),
    action("在右侧增加一列", TableColumnsSplit, () =>
      chain().addColumnAfter().run()
    ),
    action("删除表格", TableCellsMerge, () => chain().deleteTable().run()),
  ];
  action("切换 Markdown 源码", FileCode2, toggleCode).className =
    "nb-toggle-code";
  function float() {
    tableTools.forEach(item => (item.hidden = !editor.isActive("table")));
    const range = window.getSelection();
    selection.hidden = true;
    if (
      preview ||
      !source.hidden ||
      !range?.rangeCount ||
      range.isCollapsed ||
      !element.contains(range.anchorNode)
    )
      return;
    const rect = range.getRangeAt(0).getBoundingClientRect();
    if (rect.top < 50 || rect.top > innerHeight) return;
    selection.hidden = false;
    selection.style.left =
      Math.min(innerWidth - selection.offsetWidth - 8, Math.max(8, rect.left)) +
      "px";
    selection.style.top = rect.top - selection.offsetHeight - 6 + "px";
  }
  float();
  document.addEventListener("selectionchange", float, { signal });
  window.addEventListener("scroll", () => (selection.hidden = true), {
    signal,
  });
  signal.addEventListener("abort", () => {
    editor.destroy();
    assets.forEach(url => URL.revokeObjectURL(url));
  });
  function setPreview(value: boolean) {
    preview = value;
    if (!source.hidden) toggleCode();
    selection.hidden = true;
    tools.hidden = value;
    editor.setEditable(!value, false);
  }
  return {
    markdown,
    load,
    setPreview,
    focus: () => editor.commands.focus(),
    busy: () => picking,
  };
}

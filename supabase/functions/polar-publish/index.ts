import { parse, stringify } from "npm:yaml@2.9.1";
import { unified } from "npm:unified@11.0.5";
import remarkParse from "npm:remark-parse@11.0.0";
import remarkGfm from "npm:remark-gfm@4.0.1";
import remarkMath from "npm:remark-math@6.0.0";
import { visit } from "npm:unist-util-visit@5.1.0";
import { boundedText } from "../_shared/request.ts";
import { article, validPath } from "./article.ts";

const repo = "363540372liu-png/363540372liu-png.github.io";
const url = Deno.env.get("SUPABASE_URL")!;
const token = Deno.env.get("POLAR_GITHUB_TOKEN");
const production = url === "https://vlvpzgfuffubvfkdnhhf.supabase.co";
const branch = production ? "main" : "preview/notebook-posts";
const origin = production
  ? "https://363540372liu-png.github.io"
  : "https://polar-notebook-preview.tangy-field-2945.chatgpt.site";
const markdown = unified().use(remarkParse).use(remarkGfm).use(remarkMath);
const postRoot = "src/content/posts/";
const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

async function github(path: string, body?: unknown, method = "POST") {
  const response = await fetch("https://api.github.com/repos/" + repo + path, {
    method: body ? method : "GET",
    headers: {
      Authorization: "Bearer " + token,
      Accept: "application/vnd.github+json",
      "User-Agent": "Polar-Notebook",
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(12000),
  });
  if (response.status === 409 || response.status === 422)
    throw Error("conflict");
  if (!response.ok) throw Error("github");
  return response.json();
}
function readPost(encoded: string) {
  const source = new TextDecoder().decode(
    Uint8Array.from(atob(encoded), v => v.charCodeAt(0))
  );
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(source);
  if (!match) throw Error("invalid");
  const meta = parse(match[1], { maxAliasCount: 0 });
  if (meta.sample || meta.draft || !meta.pubDatetime) throw Error("invalid");
  return { meta, body: match[2].trim() };
}
function referencedImages(body: string) {
  const images = new Set<string>();
  visit(markdown.parse(body), node => {
    if (node.type === "html") throw Error("invalid");
    if (
      node.type === "link" ||
      node.type === "image" ||
      node.type === "definition"
    ) {
      if (!/^(?:https?:\/\/|mailto:|\/(?!\/)|#)/i.test(node.url))
        throw Error("invalid");
      if (node.type === "image" && node.url.startsWith("/images/notebook/")) {
        const name = node.url.slice("/images/notebook/".length);
        if (
          !uuid.test(name.split(".")[0]) ||
          !/^[-a-f0-9]{36}\.(png|jpg|webp)$/.test(name)
        )
          throw Error("invalid");
        images.add(name);
      }
    }
  });
  if (images.size > 20) throw Error("invalid");
  return images;
}
function encodeImage(bytes: Uint8Array, name: string) {
  const magic = name.endsWith(".jpg")
    ? [255, 216, 255]
    : name.endsWith(".png")
      ? [137, 80, 78, 71, 13, 10, 26, 10]
      : [82, 73, 70, 70];
  if (
    !magic.every((v, i) => bytes[i] === v) ||
    (name.endsWith(".webp") &&
      String.fromCharCode(...bytes.slice(8, 12)) !== "WEBP")
  )
    throw Error("invalid");
  let raw = "";
  for (let i = 0; i < bytes.length; i += 16384)
    raw += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(raw);
}

Deno.serve(async request => {
  const headers = {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Headers":
      "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Cache-Control": "no-store",
  };
  const send = (body: unknown, status = 200) =>
    Response.json(body, { headers, status });
  if (request.headers.get("origin") !== origin) return send({}, 403);
  if (request.method === "OPTIONS")
    return new Response(null, { headers, status: 204 });
  if (request.method !== "POST") return send({}, 405);
  const authorization = request.headers.get("authorization") ?? "";
  if (!authorization.startsWith("Bearer ")) return send({}, 401);
  const auth = {
    Authorization: authorization,
    apikey: Deno.env.get("SUPABASE_ANON_KEY")!,
  };
  const supabase = (path: string, body?: unknown) =>
    fetch(url + path, {
      method: body ? "POST" : "GET",
      headers: { ...auth, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10000),
    });
  try {
    const identity = await supabase("/auth/v1/user");
    if (!identity.ok) return send({}, 401);
    const { id: uid } = await identity.json();
    const permission = await supabase("/rest/v1/rpc/polar_can_write", {});
    if (!permission.ok || (await permission.json()) !== true)
      return send({}, 403);
    const input = JSON.parse(await boundedText(request, 4096));
    const { action, id, revision } = input;
    if (action === "target") return send({ branch, ready: !!token });
    if (
      !["open", "publish", "withdraw"].includes(action) ||
      typeof id !== "string" ||
      !uuid.test(id)
    )
      return send({}, 400);
    if (!token) return send({ error: "not_configured" }, 503);
    async function current() {
      const res = await supabase("/rest/v1/rpc/polar_notebook", {
        p_action: "read",
        p_id: id,
      });
      if (!res.ok) throw Error("conflict");
      const row = await res.json();
      if (
        !row ||
        row.revision !== revision ||
        row.content.kind !== "draft" ||
        row.content.trashed !== false
      )
        throw Error("conflict");
      return row.content;
    }
    const draft = action === "open" ? null : await current();
    const path = draft ? (draft.path ?? "note-" + id + ".md") : input.path;
    if (!validPath(path)) return send({}, 422);
    const head = await github("/git/ref/heads/" + branch);
    const parent = head.object.sha;
    const base = await github("/git/commits/" + parent);
    const tree = await github("/git/trees/" + base.tree.sha + "?recursive=1");
    if (tree.truncated) throw Error("github");
    const files = new Map<string, string>();
    for (const item of tree.tree)
      if (item.type === "blob" && item.mode === "100644")
        files.set(item.path, item.sha);
    const fullPath = postRoot + path;
    const sha = files.get(fullPath);
    const previous = sha
      ? readPost((await github("/git/blobs/" + sha)).content)
      : null;
    if (!draft) {
      if (!previous) return send({}, 404);
      const { meta, body } = previous;
      return send({
        path,
        sha,
        title: meta.title,
        description: meta.description,
        body,
        region: meta.region ?? "inaccessibility",
        tags: (meta.tags ?? []).join("，"),
        published: true,
      });
    }
    if (action === "withdraw" && !draft.published) return send({}, 409);
    if (action === "withdraw" && !sha)
      return send({ branch, path, sha: null, published: false });
    const entries = [];
    let nextSha = null;
    if (action === "publish") {
      const { metadata, body } = article(
        draft,
        previous?.meta ?? {},
        new Date().toISOString()
      );
      const names = referencedImages(body);
      if (sha !== (draft.sha ?? undefined)) {
        if (
          previous &&
          previous.body === body.trim() &&
          previous.meta.title === metadata.title &&
          previous.meta.description === metadata.description &&
          previous.meta.region === metadata.region &&
          JSON.stringify(previous.meta.tags) === JSON.stringify(metadata.tags)
        )
          return send({ branch, path, sha, published: true });
        return send({}, 409);
      }
      for (const name of names) {
        const imagePath = "public/images/notebook/" + name;
        if (files.has(imagePath)) continue;
        const image = await supabase(
          "/storage/v1/object/authenticated/polar-notebook/" + uid + "/" + name
        );
        if (!image.ok) throw Error("invalid");
        const bytes = new Uint8Array(await image.arrayBuffer());
        if (bytes.byteLength > 5242880) throw Error("invalid");
        const blob = await github("/git/blobs", {
          content: encodeImage(bytes, name),
          encoding: "base64",
        });
        entries.push({
          path: imagePath,
          mode: "100644",
          type: "blob",
          sha: blob.sha,
        });
      }
      const content =
        "---\n" +
        stringify(metadata, { lineWidth: 0 }) +
        "---\n\n" +
        body.trim() +
        "\n";
      nextSha = (await github("/git/blobs", { content, encoding: "utf-8" }))
        .sha;
    } else if (sha !== draft.sha) return send({}, 409);
    entries.push({
      path: fullPath,
      mode: "100644",
      type: "blob",
      sha: nextSha,
    });
    const next = await github("/git/trees", {
      base_tree: base.tree.sha,
      tree: entries,
    });
    const commit = await github("/git/commits", {
      parents: [parent],
      tree: next.sha,
      message: "notebook: " + action + " " + path,
    });
    await current();
    await github(
      "/git/refs/heads/" + branch,
      { sha: commit.sha, force: false },
      "PATCH"
    );
    return send({
      path,
      sha: nextSha,
      published: action === "publish",
      branch,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "";
    if (reason === "conflict") return send({}, 409);
    if (reason === "invalid" || error instanceof SyntaxError)
      return send({}, 422);
    return send({ error: "unavailable" }, 502);
  }
});

import { get, set, entries, update, del } from "idb-keyval";
import { client, rpc } from "@/lib/polar-client";

export type Draft = {
  title: string;
  body: string;
  region: string;
  tags: string;
  description: string;
  kind: "private" | "draft" | "idea";
  trashed: boolean;
  words: number;
  path?: string;
  sha?: string;
  published?: boolean;
};
export type RecordData = {
  id: string;
  revision: number;
  updated: string;
  content: Draft;
};
type Row = Omit<RecordData, "content"> &
  Omit<Draft, "body" | "tags" | "region" | "description">;
type Local = RecordData & { versions: RecordData[] };
type Version = Pick<Row, "revision" | "updated" | "title">;

export function blank(): RecordData {
  return {
    id: crypto.randomUUID(),
    revision: 0,
    updated: new Date().toISOString(),
    content: {
      title: "",
      body: "",
      region: "station-1810",
      tags: "",
      description: "",
      kind: "draft",
      trashed: false,
      words: 0,
    },
  };
}

export function notebookStore(user: string | null, signal: AbortSignal) {
  const scope = "polar:notebook:" + (user ?? "trial") + ":";
  const localKey = (id: string) => scope + "draft:" + id;
  const pendingKey = (id: string) => scope + "pending:" + id;
  const cloud = <T>(
    action: string,
    id?: string,
    revision?: number,
    content?: Draft
  ) =>
    rpc<T>(
      "polar_notebook",
      { p_action: action, p_id: id, p_revision: revision, p_content: content },
      signal
    );
  const row = (record: RecordData): Row => ({ ...record, ...record.content });
  async function list() {
    const records = await entries<string, Local>();
    const cached = records
      .filter(
        ([key]) => typeof key === "string" && key.startsWith(scope + "draft:")
      )
      .map(([, value]) => row(value));
    const remote = user ? await cloud<Row[]>("list") : cached;
    const pending = records
      .filter(
        ([key]) => typeof key === "string" && key.startsWith(scope + "pending:")
      )
      .map(([, value]) => row(value));
    return [
      ...pending,
      ...remote.filter(item => !pending.some(other => other.id === item.id)),
    ];
  }
  async function read(id: string): Promise<RecordData> {
    const pending = await get<RecordData>(pendingKey(id));
    if (pending) return pending;
    if (user) {
      const result = await cloud<RecordData>("read", id);
      if (!result) throw Error("找不到这份手稿。");
      return { ...result, id };
    }
    const record = await get<Local>(localKey(id));
    if (!record) throw Error("找不到这份试写手稿。");
    return {
      id,
      revision: record.revision,
      updated: record.updated,
      content: record.content,
    };
  }
  async function versions(id: string): Promise<Version[]> {
    if (user) return cloud<Version[]>("versions", id);
    return (await get<Local>(localKey(id)))?.versions.map(row) ?? [];
  }
  async function restore(id: string, revision: number): Promise<Draft> {
    if (user) return cloud<Draft>("read", id, revision);
    const result = (await get<Local>(localKey(id)))?.versions.find(
      item => item.revision === revision
    );
    if (!result) throw Error("找不到这份历史版本。");
    return result.content;
  }
  async function save(record: RecordData) {
    if (user) {
      const revision = await cloud<number>(
        "save",
        record.id,
        record.revision,
        record.content
      );
      return revision;
    }
    await update<Local>(localKey(record.id), previous => {
      if ((previous?.revision ?? 0) !== record.revision)
        throw Error("conflict");
      const versions = previous
        ? [
            {
              id: previous.id,
              revision: previous.revision,
              updated: previous.updated,
              content: previous.content,
            },
            ...previous.versions,
          ].slice(0, 40)
        : [];
      return { ...record, revision: record.revision + 1, versions };
    });
    return record.revision + 1;
  }
  const cache = (record: RecordData) => set(pendingKey(record.id), record);
  const pending = (id: string) => get<RecordData>(pendingKey(id));
  const clear = (id: string) => del(pendingKey(id));
  async function post(
    action: "open" | "publish" | "withdraw" | "target",
    record: RecordData
  ) {
    if (!user) throw Error("试写模式不能操作 GitHub。");
    const { data, error } = await (
      await client()
    ).functions.invoke("polar-publish", {
      body: {
        action,
        id: record.id,
        revision: record.revision,
        path: record.content.path,
      },
      signal,
    });
    if (error) {
      const status = error.context?.status;
      if (status === 409)
        throw Error(
          "文章或手稿已有更新。请保留当前副本，核对最新版本后再提交。"
        );
      if (status === 422)
        throw Error(
          "请检查标题、分区、图片和正文。发布仅支持安全的 Markdown。"
        );
      throw Error("发布服务未就绪或请求失败。请核对 GitHub 记录后重试。");
    }
    return data;
  }
  const storage = async () => (await client()).storage.from("polar-notebook");
  async function image(file: File) {
    const ext = (
      {
        "image/jpeg": "jpg",
        "image/png": "png",
        "image/webp": "webp",
      } as Record<string, string>
    )[file.type];
    if (!ext || file.size > 5 * 1024 * 1024)
      throw Error("请选择 5 MB 以内的 JPG、PNG 或 WebP 图片。");
    const name = crypto.randomUUID() + "." + ext;
    if (user) {
      const { error } = await (await storage()).upload(user + "/" + name, file);
      if (error) throw Error("图片上传失败，请联网重试。");
    } else await set(scope + "image:" + name, file);
    return "/images/notebook/" + name;
  }
  async function imageBlob(name: string) {
    if (!user) return get<Blob>(scope + "image:" + name);
    const { data } = await (await storage()).download(user + "/" + name);
    return data;
  }
  return {
    list,
    read,
    versions,
    restore,
    save,
    cache,
    pending,
    clear,
    post,
    image,
    imageBlob,
  };
}

import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";

test("only writers own drafts and history, stale writes fail, revocation is immediate", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const first = randomUUID(),
    second = randomUUID(),
    reader = randomUUID(),
    id = randomUUID();
  await db.exec(`
 create role anon;create role authenticated;
 create schema auth; create schema polar_private;create schema storage;
 create table auth.users(id uuid primary key);
 create function auth.uid() returns uuid language sql stable as
 'select nullif(current_setting(''request.jwt.claim.sub'',true),'''')::uuid';
 grant usage on schema auth to authenticated;
 create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
 create table storage.objects(bucket_id text,name text);
 create function storage.foldername(text) returns text[] language sql immutable as
 'select string_to_array($1,''/'')';
 alter table storage.objects enable row level security;
 grant usage on schema storage to authenticated;
 grant select,insert on storage.objects to authenticated;
 insert into auth.users values ('${first}'),('${second}'),('${reader}');
 `);
  await db.exec(
    await readFile(
      new URL(
        "../supabase/migrations/202612220001_polar_notebook.sql",
        import.meta.url
      ),
      "utf8"
    )
  );
  await db.query("insert into polar_private.writers values ($1),($2)", [
    first,
    second,
  ]);
  const run = (uid, sql, params = []) =>
    db.transaction(async tx => {
      await tx.exec(
        uid ? "set local role authenticated" : "set local role anon"
      );
      await tx.query("select set_config('request.jwt.claim.sub',$1,true)", [
        uid ?? "",
      ]);
      return (await tx.query(sql, params)).rows[0]?.result;
    });
  const call = (uid, action, revision = null, title = null) =>
    run(uid, "select polar_notebook($1,$2,$3,$4) as result", [
      action,
      id,
      revision,
      title ? JSON.stringify({ title, kind: "private" }) : null,
    ]);
  await assert.rejects(call(null, "list"), /permission denied/);
  await assert.rejects(call(reader, "list"), /writer_required/);
  await assert.rejects(call(reader, "save", 0, "bad"), /writer_required/);
  assert.equal(await call(first, "save", 0, "one"), 1);
  assert.equal(await call(first, "save", 0, "one"), 1);
  assert.equal(await call(first, "save", 1, "two"), 2);
  await assert.rejects(call(first, "save", 1, "stale"), /stale_revision/);
  assert.equal((await call(first, "read", 1)).title, "one");
  assert.equal((await call(first, "read")).content.title, "two");
  assert.equal((await call(first, "versions")).length, 1);
  assert.equal((await call(first, "list"))[0].title, "two");
  assert.equal(await call(second, "read"), null);
  assert.deepEqual(await call(second, "versions"), []);
  assert.deepEqual(await call(second, "list"), []);
  await assert.rejects(
    run(second, "select * from polar_private.manuscripts"),
    /permission denied/
  );
  const upload = uid =>
    run(uid, "insert into storage.objects values ('polar-notebook',$1)", [
      first + "/photo.jpg",
    ]);
  await upload(first);
  await assert.rejects(upload(second), /row-level security/);
  assert.equal(
    await run(second, "select count(*)::int as result from storage.objects"),
    0
  );
  await db.query("delete from polar_private.writers where user_id=$1", [first]);
  await assert.rejects(call(first, "read"), /writer_required/);
  await assert.rejects(upload(first), /row-level security/);
});

import { parse, stringify } from "yaml";
import {
  article,
  validPath,
} from "../supabase/functions/polar-publish/article.ts";

test("publishing preserves article identity and rejects private entries and unsafe paths", () => {
  const data = {
    kind: "draft",
    trashed: false,
    title: "考察：南极\nfeatured: true",
    tags: "冰，冰,海",
    region: "station-1810",
    description: "",
    body: "观测记录",
  };
  const previous = {
    pubDatetime: "2020-01-01T00:00:00Z",
    interactionId: "a".repeat(64),
  };
  const { metadata } = article(data, previous, "2026-12-22T00:00:00Z");
  const saved = parse(stringify(metadata));
  assert.equal(saved.interactionId, previous.interactionId);
  assert.equal(saved.pubDatetime, previous.pubDatetime);
  assert.equal(saved.featured, false);
  assert.deepEqual(saved.tags, ["冰", "海"]);
  for (const patch of [
    { kind: "private" },
    { kind: "idea" },
    { trashed: true },
    { region: "invalid" },
  ])
    assert.throws(() => article({ ...data, ...patch }, previous, ""));
  assert.ok(validPath("2026/冰川.md"));
  for (const path of [
    "../x.md",
    "x.mdx",
    "/x.md",
    "x.md/../../y.md",
    "a%2Fb.md",
  ])
    assert.equal(validPath(path), false);
});

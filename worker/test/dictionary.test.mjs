import test from "node:test";
import assert from "node:assert/strict";
import { openDictionary, publishDictionary, saveDictionary } from "../src/dictionary.ts";
import { personalPath, storage, word } from "./storage.mjs";

const save = (env, basePersonal, summary) => saveDictionary(env, {
  ...word, basePersonal, personal: { ...basePersonal, summary },
});

test("a draft retains its original baseline across further saves and external writes", async (t) => {
  const { env, events, files } = storage(t);
  const { personal: base } = await openDictionary(env, word);
  const first = await save(env, base, "first");
  await assert.rejects(save(env, base, "stale version"), { status: 409 });
  files.set(personalPath, JSON.stringify({ ...base, summary: "external" }));
  await save(env, first.personal, "second");
  await assert.rejects(publishDictionary(env, {}), { status: 409 });
  assert.equal(events.writes, 0);
  assert.equal(JSON.parse(files.get(personalPath)).summary, "external");
  const reopened = await openDictionary(env, word);
  assert.equal(reopened.personal.summary, "second");
  assert.equal(reopened.unpublished, true);
});

test("unrelated changes allow publication, concurrent edits protect existing files from deletion", async (t) => {
  const { env, files } = storage(t);
  const { personal } = await openDictionary(env, word);
  const first = await save(env, personal, "first");
  files.set("unrelated", "ok");
  await publishDictionary(env, {});
  assert.equal(JSON.parse(files.get(personalPath)).summary, "first");
  await save(env, first.personal, "");
  files.set(personalPath, JSON.stringify({ ...personal, summary: "external edit" }));
  await assert.rejects(publishDictionary(env, {}), { status: 409 });
  assert.equal(JSON.parse(files.get(personalPath)).summary, "external edit");
});

test("identical content on GitHub is reconciled without another commit", async (t) => {
  const { env, events, files } = storage(t);
  const { personal } = await openDictionary(env, word);
  const draft = await save(env, personal, "ready");
  files.set(personalPath, JSON.stringify(draft.personal));
  const result = await publishDictionary(env, {});
  assert.equal(result.status, "unchanged");
  assert.equal(result.sync.dictionaryPendingCount, 0);
  assert.equal(events.writes, 0);
});

test("a newer private edit survives publication and can be published next", async (t) => {
  const { env, events, files } = storage(t);
  const { personal } = await openDictionary(env, word);
  const first = await save(env, personal, "first");
  events.beforePatch = async () => {
    delete events.beforePatch;
    await save(env, first.personal, "second");
  };
  const published = await publishDictionary(env, {});
  assert.equal(published.sync.dictionaryPendingCount, 1);
  assert.equal(JSON.parse(files.get(personalPath)).summary, "first");
  assert.equal((await openDictionary(env, word)).personal.summary, "second");
  await publishDictionary(env, {});
  assert.equal(JSON.parse(files.get(personalPath)).summary, "second");
});

test("legacy drafts cannot silently replace an unverified published version", async (t) => {
  const { env, events, objects } = storage(t);
  const { personal } = await openDictionary(env, word);
  await save(env, personal, "legacy");
  const row = [...objects.values()][0];
  const legacy = JSON.parse(row.value);
  delete legacy.basePublishedSha;
  row.value = JSON.stringify(legacy);
  await assert.rejects(publishDictionary(env, {}), { status: 409 });
  assert.equal(events.writes, 0);
  assert.equal((await openDictionary(env, word)).personal.summary, "legacy");
});

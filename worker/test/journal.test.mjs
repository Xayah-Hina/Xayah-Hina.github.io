import test from "node:test";
import assert from "node:assert/strict";
import { deleteJournal, journalYearData, saveJournal } from "../src/journal.ts";
import { singaporeTimestamp } from "../src/utils.ts";
import { storage } from "./storage.mjs";

function create(publishedAt = "2025-01-01T12:00:00+08:00", keys = []) {
  const id = publishedAt.slice(0, 19).replace(/[-:]/g, "").replace("T", "-") + "-aaaa";
  return {
    mode: "create",
    entry: { id, publishedAt, content: "draft", images: [] },
    images: keys.map((key) => ({ kind: "new", key, alt: "photo" })),
    uploads: keys.map((key) => ({ key, name: "test.png", type: "image/png", data: "iVBORw0KGgo=" })),
  };
}

const edit = (baseEntry) => ({
  mode: "edit", baseEntry, images: [], uploads: [],
  entry: { id: baseEntry.id, publishedAt: baseEntry.publishedAt, content: "edit", images: [] },
});

for (const keys of [[], ["photo"]]) {
  test("retries after a lost response publish only once, images: " + keys.length, async (t) => {
    const { env, events, objects } = storage(t);
    const request = create(undefined, keys);
    events.loseResponse = true;
    await assert.rejects(saveJournal(env, request), /response lost/);
    assert.equal(objects.size, keys.length);
    const writes = events.writes;
    const result = await saveJournal(env, request);
    assert.equal(result.entries.length, 1);
    assert.equal(result.status, "created");
    assert.deepEqual(await saveJournal(env, request), result);
    if (keys.length) request.uploads[0].data = "iVBORw0KGgs=";
    else request.entry.content = "a different entry";
    await assert.rejects(saveJournal(env, request), { status: 409 });
    assert.equal(events.writes, writes);
    assert.equal(events.puts, keys.length);
    assert.equal(events.commits, 1);
  });
}

test("a fast client clock cannot produce an update predating publication", async (t) => {
  const { env } = storage(t);
  const future = (minutes) => singaporeTimestamp(new Date(Date.now() + minutes * 60000));
  await assert.rejects(saveJournal(env, create(future(30))), { status: 400 });
  const result = await saveJournal(env, create(future(2)));
  const [base] = result.entries;
  const updated = await saveJournal(env, edit(base));
  assert.ok(updated.entries[0].updatedAt >= base.publishedAt);
  const retry = edit(updated.entries[0]);
  retry.entry.content = "second";
  const second = await saveJournal(env, retry);
  assert.ok(second.entries[0].updatedAt >= updated.entries[0].updatedAt);
});

test("stale edits and deletes cannot overwrite a newer entry", async (t) => {
  const { env, events } = storage(t);
  const { year, entries: [baseEntry] } = await saveJournal(env, create());
  await saveJournal(env, edit(baseEntry));
  const writes = events.writes;
  await assert.rejects(saveJournal(env, edit(baseEntry)), { status: 409 });
  await assert.rejects(deleteJournal(env, { year, id: baseEntry.id, baseEntry }), { status: 409 });
  assert.equal(events.writes, writes);
});

test("duplicate images are rejected and deleting the last entry retains the original media", async (t) => {
  const { env, objects } = storage(t);
  const { year, entries: [baseEntry] } = await saveJournal(env, create(undefined, ["image"]));
  const photo = { ...baseEntry.images[0], kind: "existing" };
  await assert.rejects(saveJournal(env, { ...edit(baseEntry), images: [photo, photo] }), { status: 400 });
  const result = await deleteJournal(env, { year, id: baseEntry.id, baseEntry });
  assert.deepEqual(result.years, []);
  assert.equal(objects.size, 1);
  await assert.rejects(journalYearData(env, year), { status: 404 });
});

for (const failure of [{ failPut: 2 }, { advanceAfterPut: true }, { rejectPatch: true }]) {
  test("definitely unpublished uploads are cleaned up on " + Object.keys(failure)[0], async (t) => {
    const { env, events, objects } = storage(t);
    Object.assign(events, failure);
    await assert.rejects(saveJournal(env, create(undefined, ["a", "b"])),
      failure.failPut ? /R2 unavailable/ : { status: 409 });
    assert.equal(objects.size, 0);
    assert.equal(events.commits, 0);
  });
}

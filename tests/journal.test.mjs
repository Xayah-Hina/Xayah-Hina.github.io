import test from "node:test";
import assert from "node:assert/strict";
import {
  creationIdentity, hasUnsavedChanges, loadPublicCatalog, loadPublicYear,
  requestedYear, selectedAfterWrite,
} from "../site/journal.js";

const entry = {
  id: "20260101-000000-abcd", publishedAt: "2026-01-01T00:00:00+08:00",
  content: "Sample", images: [{ src: "photo.png", alt: "one" }],
};

test("a new editor keeps its creation identity until reset", () => {
  const editor = {};
  const first = creationIdentity(editor);
  assert.equal(creationIdentity(editor), first);
  assert.equal(first.id.slice(0, 15), first.publishedAt.slice(0, 19).replace(/[-:]/g, "").replace("T", "-"));
  editor.creation = null;
  assert.notEqual(creationIdentity(editor), first);
});

test("discard guard detects text, removal, new images and alternative text", () => {
  const [photo] = entry.images;
  assert.equal(hasUnsavedChanges(null, "", []), false);
  assert.equal(hasUnsavedChanges(null, "one", []), true);
  assert.equal(hasUnsavedChanges(null, "", [{ kind: "new" }]), true);
  assert.equal(hasUnsavedChanges(entry, entry.content, entry.images), false);
  assert.equal(hasUnsavedChanges(entry, entry.content, []), true);
  assert.equal(hasUnsavedChanges(entry, entry.content, [{ ...photo, alt: "two" }]), true);
  assert.equal(hasUnsavedChanges(entry, "changed", entry.images), true);
});

test("live catalog controls the new year and respects explicit routes", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ years: [2026, 2027] }));
  const years = await loadPublicCatalog(async () => ({ default: { years: [2026] } }));
  assert.equal(requestedYear(years, ""), "2027");
  assert.equal(requestedYear(years, "#journal/2027"), "2027");
  assert.equal(requestedYear(years, "#journal/2026"), "2026");
  assert.equal(requestedYear(years, "#journal/2020"), "2027");
  assert.equal(requestedYear([], "#journal/2027"), "");
});

test("a late delete or edit keeps the selected year unless it was removed", () => {
  assert.equal(selectedAfterWrite(["2027", "2026"], "2026", "2027", false), "2026");
  assert.equal(selectedAfterWrite(["2027", "2026"], "2026", "2027", true), "2027");
  assert.equal(selectedAfterWrite(["2026"], "2027", "2027", false), "2026");
  assert.equal(selectedAfterWrite([], "2027", "2027", false), "");
});

test("malformed and unavailable responses use validated backups, never resurrect a removed year", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  const backup = t.mock.fn(async () => ({ default: [entry] }));
  assert.deepEqual(await loadPublicCatalog(async () => ({ default: { years: [2026] } })), ["2026"]);
  assert.deepEqual(await loadPublicYear("2026", backup), [entry]);
  fetch.mock.mockImplementation(async () => Response.json({ entries: [{ ...entry, images: [null] }] }));
  assert.deepEqual(await loadPublicYear("2026", backup), [entry]);
  fetch.mock.mockImplementation(async () => Response.json({}, { status: 503 }));
  assert.deepEqual(await loadPublicYear("2026", backup), [entry]);
  fetch.mock.mockImplementation(async () => { throw new Error("offline"); });
  assert.deepEqual(await loadPublicYear("2026", backup), [entry]);
  await assert.rejects(loadPublicYear("2026", async () => ({ default: [{}] })));
  fetch.mock.mockImplementation(async () => Response.json({ error: "removed" }, { status: 404 }));
  assert.equal(await loadPublicYear("2026", backup), null);
  assert.equal(backup.mock.callCount(), 4);
});

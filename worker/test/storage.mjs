import assert from "node:assert/strict";
import { moduleSource } from "../src/utils.ts";

export const word = { entryId: "example", canonicalKey: "example", word: "example", shard: 0 };
export const personalPath = "personal/ex/example.json";

// Isolated in-memory Contents and Git Data APIs. Files only become visible
// when the simulated branch ref moves. There is no network fallback.
export function storage(t) {
  const files = new Map([["journals/catalog.js", moduleSource({ years: [] })]]);
  const objects = new Map();
  const blobs = new Map();
  let serial = 0;
  const version = () => (++serial).toString(16).padStart(40, "0");
  let head = version();
  let tree;
  const events = { writes: 0, puts: 0, commits: 0 };
  const env = {
    GITHUB_OWNER: "test", GITHUB_REPO: "site", GITHUB_BRANCH: "master", GITHUB_TOKEN: "test",
    PUBLIC_SITE_ORIGIN: "https://site.invalid", MEDIA_ORIGIN: "https://media.xayah.me",
    DICTIONARY_ORIGIN: "https://dictionary.invalid", DICTIONARY_GITHUB_REPO: "dict",
    DICTIONARY_GITHUB_BRANCH: "master",
    CONTENT: {
      async list({ prefix }) {
        return { truncated: false, objects: [...objects.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })) };
      },
      async get(key) {
        const item = objects.get(key);
        if (!item) return null;
        const response = new Response(item.value);
        return { ...item, body: response.body, json: () => response.json() };
      },
      async put(key, value, { onlyIf, httpMetadata }) {
        events.puts++;
        const prior = objects.get(key);
        if (onlyIf.etagMatches && onlyIf.etagMatches !== prior?.etag) return null;
        if (onlyIf.etagDoesNotMatch === "*" && prior) return null;
        if (events.failPut === events.puts) throw new Error("R2 unavailable");
        const item = { value, size: value.length, etag: version(), httpMetadata };
        objects.set(key, item);
        if (events.advanceAfterPut) head = version();
        return item;
      },
      async delete(keys) {
        for (const key of keys) objects.delete(key);
      },
    },
  };

  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const target = new URL(url);
    if (target.origin === env.DICTIONARY_ORIGIN) return Response.json([word]);
    assert.equal(target.origin, "https://api.github.com");
    const path = target.pathname.replace(/^\/repos\/test\/(site|dict)\//, "");
    const body = options.body && JSON.parse(options.body);
    if (options.method && options.method !== "GET") events.writes++;
    if (path === "git/ref/heads/master") return Response.json({ object: { sha: head } });
    if (path.startsWith("contents/")) {
      const name = decodeURIComponent(path.slice(9));
      if (!files.has(name)) return Response.json({ message: "Not Found" }, { status: 404 });
      const content = Buffer.from(files.get(name)).toString("base64");
      return Response.json({ type: "file", sha: content, encoding: "base64", content });
    }
    if (path === "git/commits/" + head) return Response.json({ sha: head, tree: { sha: version() } });
    const sha = version();
    if (path === "git/blobs") blobs.set(sha, Buffer.from(body.content, "base64").toString());
    else if (path === "git/trees") tree = body.tree;
    else if (path === "git/commits") assert.deepEqual(body.parents, [head]);
    else if (path === "git/refs/heads/master") {
      assert.equal(body.force, false);
      if (events.rejectPatch) return Response.json({}, { status: 422 });
      await events.beforePatch?.();
      for (const file of tree) {
        if (file.sha === null) files.delete(file.path);
        else files.set(file.path, blobs.get(file.sha));
      }
      head = body.sha;
      events.commits++;
      if (events.loseResponse) throw new Error("response lost");
      return Response.json({});
    } else assert.fail("Unexpected request " + path);
    return Response.json({ sha }, { status: 201 });
  });
  return { env, files, objects, events };
}

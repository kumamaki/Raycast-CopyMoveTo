import assert from "node:assert/strict";
import test from "node:test";

import type { Destination } from "../src/domain/destination";
import {
  buildImportPreview,
  countImportStatuses,
  mergeImportedDestinations,
  parseJsonImport,
} from "../src/domain/import";

const existing: Destination = {
  id: "existing-id",
  name: "Invoices",
  path: "/Users/example/Invoices",
  keywords: ["billing"],
  copy: true,
  move: true,
  pinned: false,
};

test("JSON import requires an array and validates field types", () => {
  assert.deepEqual(parseJsonImport('{"name":"Invoices"}').fatalErrors, ["The JSON root must be an array."]);

  const parsed = parseJsonImport(
    JSON.stringify([
      {
        name: "Invoices",
        path: "/Users/example/Invoices",
        keywords: "billing",
        copy: "true",
      },
    ]),
  );
  assert.equal(parsed.entries[0].draft, undefined);
  assert.deepEqual(parsed.entries[0].errors, ["keywords must be an array of strings.", "copy must be a boolean."]);
});

test("preview distinguishes valid, duplicate, invalid, and missing-folder entries", async () => {
  const parsed = parseJsonImport(
    JSON.stringify([
      { name: "Archive", path: "/Archive" },
      { name: "Invoices", path: "/Other" },
      { name: "", path: "/Invalid" },
      { name: "Missing", path: "/Missing" },
    ]),
  );
  const preview = await buildImportPreview(parsed, [existing], async (path) => path !== "/Missing");

  assert.deepEqual(countImportStatuses(preview), {
    valid: 1,
    duplicate: 1,
    invalid: 1,
    missingFolder: 1,
  });
  assert.deepEqual(
    preview.items.map((item) => item.status),
    ["valid", "duplicate", "invalid", "missing-folder"],
  );
});

test("skip strategy imports only non-duplicate valid entries", async () => {
  const parsed = parseJsonImport(
    JSON.stringify([
      { name: "Archive", path: "/Archive" },
      { name: "Invoices", path: "/Other" },
    ]),
  );
  let id = 0;
  const preview = await buildImportPreview(
    parsed,
    [existing],
    async () => true,
    () => `id-${(id += 1)}`,
  );
  const result = mergeImportedDestinations([existing], preview, "skip");

  assert.equal(result.importedCount, 1);
  assert.equal(result.skippedCount, 1);
  assert.deepEqual(
    result.changes.map((change) => [change.before?.name, change.after?.name]),
    [[undefined, "Archive"]],
  );
});

test("replace strategy keeps the one original ID and applies the imported settings", async () => {
  const parsed = parseJsonImport(JSON.stringify([{ name: "Invoices", path: "/New", pinned: true }]));
  const preview = await buildImportPreview(
    parsed,
    [existing],
    async () => true,
    () => "replacement-id",
  );
  const result = mergeImportedDestinations([existing], preview, "replace");

  assert.equal(result.replacedCount, 1);
  assert.equal(result.importedCount, 0);
  assert.deepEqual(result.changes, [
    {
      before: existing,
      after: { ...existing, path: "/New", keywords: [], pinned: true },
    },
  ]);
});

test("skip strategy prevents duplicate IDs, names, and paths from entering the library", async () => {
  const parsed = parseJsonImport(
    JSON.stringify([
      { id: "existing-id", name: "Invoices Copy", path: "/Invoices Copy" },
      { id: "name-collision", name: "Invoices", path: "/Other" },
      { id: "path-collision", name: "Archive", path: "/Users/example/Invoices" },
    ]),
  );
  const preview = await buildImportPreview(parsed, [existing], async () => true);
  const result = mergeImportedDestinations([existing], preview, "skip");

  assert.equal(result.importedCount, 0);
  assert.equal(result.skippedCount, 3);
  assert.deepEqual(result.changes, []);
});

test("replace visibly skips a single row that matches more than one saved destination", async () => {
  const archive: Destination = { ...existing, id: "archive", name: "Archive", path: "/Archive" };
  const parsed = parseJsonImport(JSON.stringify([{ name: existing.name, path: archive.path }]));
  const preview = await buildImportPreview(parsed, [existing, archive], async () => true);

  assert.equal(preview.items[0].status, "duplicate");
  assert.match(preview.items[0].messages.join(" "), /matches multiple.*Invoices, Archive/i);
  assert.deepEqual(mergeImportedDestinations([existing, archive], preview, "replace").changes, []);
});

test("first eligible row wins when incoming rows match each other or the same saved destination", async () => {
  const parsed = parseJsonImport(
    JSON.stringify([
      { name: existing.name, path: "/New" },
      { name: "Renamed Invoices", path: existing.path },
      { name: "Duplicate of first", path: "/New" },
    ]),
  );
  const preview = await buildImportPreview(parsed, [existing], async () => true);
  const result = mergeImportedDestinations([existing], preview, "replace");

  assert.equal(result.replacedCount, 1);
  assert.equal(result.skippedCount, 2);
  assert.equal(result.changes[0].after?.path, "/New");
  assert.match(preview.items[1].messages.join(" "), /earlier import entry/);
  assert.match(preview.items[2].messages.join(" "), /earlier import entry/);
});

test("using a stale preview cannot replace edited data or add a newly conflicting destination", async () => {
  const add = parseJsonImport(JSON.stringify([{ name: "Archive", path: "/Archive" }]));
  const addPreview = await buildImportPreview(add, [existing], async () => true);
  assert.throws(
    () => mergeImportedDestinations([{ ...existing, name: "Archive" }], addPreview, "skip"),
    /changed since the preview/,
  );

  const replace = parseJsonImport(JSON.stringify([{ name: existing.name, path: "/New" }]));
  const replacePreview = await buildImportPreview(replace, [existing], async () => true);
  assert.throws(
    () => mergeImportedDestinations([{ ...existing, pinned: true }], replacePreview, "replace"),
    /changed since the preview/,
  );
});

test("import distinguishes case-sensitive folders and refreshes alias matching on confirmation", async () => {
  const parsed = parseJsonImport(JSON.stringify([{ name: "Different folder", path: "/work" }]));
  const current = { ...existing, path: "/Work" };

  const distinct = await buildImportPreview(parsed, [current], async () => true);
  assert.equal(distinct.items[0].status, "valid");
  assert.equal(mergeImportedDestinations([current], distinct, "skip").importedCount, 1);

  const aliasKey = (path: string) => path.toLowerCase();
  const aliases = await buildImportPreview(parsed, [current], async () => true, undefined, aliasKey);
  assert.equal(aliases.items[0].status, "duplicate");
  assert.equal(mergeImportedDestinations([current], aliases, "replace", aliasKey).replacedCount, 1);
  assert.throws(() => mergeImportedDestinations([current], distinct, "skip", aliasKey), /changed since the preview/);
  assert.throws(() => mergeImportedDestinations([current], aliases, "replace"), /changed since the preview/);
});

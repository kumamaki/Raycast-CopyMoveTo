import assert from "node:assert/strict";
import test from "node:test";

import type { Destination } from "../src/domain/destination";
import {
  buildFinderFolderImportPreview,
  countFinderFolderImportStatuses,
  finderFolderImportDestinations,
} from "../src/domain/finder-folder-import";

const existing: Destination = {
  id: "existing",
  name: "Archive",
  path: "/Users/example/Archive",
  keywords: ["archive"],
  copy: true,
  move: false,
  pinned: false,
};

test("Finder folder preview skips files and saved folders", async () => {
  const preview = await buildFinderFolderImportPreview(
    ["/Users/example/Archive", "/Users/example/Invoices", "/Users/example/report.pdf"],
    [existing],
    async (path) => !path.endsWith(".pdf"),
  );

  assert.deepEqual(countFinderFolderImportStatuses(preview), { valid: 1, duplicate: 1, notFolder: 1 });
  assert.deepEqual(finderFolderImportDestinations(preview), [
    {
      id: "invoices",
      name: "Invoices",
      path: "/Users/example/Invoices",
      keywords: ["Invoices"],
      copy: true,
      move: true,
      pinned: false,
    },
  ]);
});

test("Finder folder preview makes same-name folders and IDs distinct", async () => {
  const preview = await buildFinderFolderImportPreview(
    ["/Users/example/Client A/Invoices", "/Users/example/Client B/Invoices"],
    [],
    async () => true,
  );

  assert.deepEqual(
    finderFolderImportDestinations(preview).map(({ id, name, keywords }) => ({ id, name, keywords })),
    [
      { id: "invoices", name: "Invoices", keywords: ["Invoices"] },
      { id: "invoices_2", name: "Invoices (2)", keywords: ["Invoices"] },
    ],
  );
});

test("Finder folder preview skips the same selected folder after its first occurrence", async () => {
  const preview = await buildFinderFolderImportPreview(
    ["/Users/example/Invoices", "/Users/example/Invoices/"],
    [],
    async () => true,
  );

  assert.deepEqual(countFinderFolderImportStatuses(preview), { valid: 1, duplicate: 1, notFolder: 0 });
});

test("new Finder destinations default to both operations and start unpinned", async () => {
  const preview = await buildFinderFolderImportPreview(["/Invoices"], [], async () => true);
  const [destination] = finderFolderImportDestinations(preview);

  assert.equal(destination.copy, true);
  assert.equal(destination.move, true);
  assert.equal(destination.pinned, false);

  const again = await buildFinderFolderImportPreview(["/Invoices"], [destination], async () => true);
  assert.deepEqual(countFinderFolderImportStatuses(again), { valid: 0, duplicate: 1, notFolder: 0 });
});

test("Finder preview keeps case-distinct paths and lets a filesystem key identify aliases", async () => {
  const selection = ["/Work", "/work"];
  const distinct = await buildFinderFolderImportPreview(selection, [], async () => true);
  assert.deepEqual(countFinderFolderImportStatuses(distinct), { valid: 2, duplicate: 0, notFolder: 0 });
  assert.equal(new Set(finderFolderImportDestinations(distinct).map(({ name }) => name.toLowerCase())).size, 2);

  const aliases = await buildFinderFolderImportPreview(
    selection,
    [],
    async () => true,
    (path) => path.toLowerCase(),
  );
  assert.deepEqual(countFinderFolderImportStatuses(aliases), { valid: 1, duplicate: 1, notFolder: 0 });
});

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import test from "node:test";

import type { Destination } from "../src/domain/destination";
import { buildImportPreview, parseImport } from "../src/domain/import";
import { exportDestinations } from "../src/services/destination-export";
import { checkDirExists } from "../src/utils/filesystem";

const formats = ["csv", "json"] as const;

for (const format of formats) {
  test(`${format.toUpperCase()} export round-trips saved settings and keeps prior export files`, async () => {
    const directory = await mkdtemp(`${tmpdir()}/copymoveto-export-`);
    try {
      const originals: Destination[] = [
        {
          id: "-reference",
          name: '  =Invoice, "2026"\r\nDraft ',
          path: `${directory}/Year, "2026" `,
          keywords: ["@invoice;tax", " Year", "year", "contains\na newline"],
          copy: false,
          move: true,
          pinned: true,
        },
        {
          id: "literal-apostrophe",
          name: "'=literal",
          path: `${directory}/Other`,
          keywords: ["normal"],
          copy: true,
          move: false,
          pinned: false,
        },
      ];
      await Promise.all(originals.map(({ path }) => mkdir(path)));
      const first = await exportDestinations(originals, format, directory);
      const after = await Promise.all([
        exportDestinations([], format, directory),
        exportDestinations([], format, directory),
      ]);
      assert.equal(new Set([first, ...after]).size, 3);

      const content = await readFile(first, "utf8");
      if (format === "csv") {
        assert.match(content, /^id,name,path,keywords,copy,move,pinned,copymoveto_csv_v1\n'-reference,"' {2}=Invoice/);
        assert.match(content, /,''=literal,/);
      }
      const parsed = parseImport(content, format);
      assert.deepEqual(parsed.fatalErrors, []);
      const preview = await buildImportPreview(parsed, [], checkDirExists);
      assert.deepEqual(
        preview.items.map((item) => item.destination),
        originals,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}

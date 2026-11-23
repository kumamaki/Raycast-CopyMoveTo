import { writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import type { Destination } from "../domain/destination";
import { serializeDestinationCsv } from "../domain/destination-csv";
import { numberedCopyPath } from "../domain/file-conflicts";
import type { ImportFormat } from "../domain/import";
import { checkDirExists } from "../utils/filesystem";

export async function exportDestinations(
  destinations: readonly Destination[],
  format: ImportFormat,
  exportDirectory?: string,
): Promise<string> {
  const downloads = join(homedir(), "Downloads");
  const directory = exportDirectory ?? ((await checkDirExists(downloads)) ? downloads : homedir());
  const date = new Date().toISOString().slice(0, 10);
  const desiredPath = join(directory, `copymoveto-destinations-${date}.${format}`);
  const content =
    format === "csv" ? serializeDestinationCsv(destinations) : `${JSON.stringify(destinations, null, 2)}\n`;

  for (let copy = 0; ; copy += 1) {
    const exportPath = numberedCopyPath(desiredPath, copy);
    try {
      await writeFile(exportPath, content, { encoding: "utf8", flag: "wx" });
      return exportPath;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }
    }
  }
}

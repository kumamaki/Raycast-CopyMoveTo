import { constants } from "node:fs";
import { open } from "node:fs/promises";

import type { DestinationChange } from "../domain/destination";
import { detectImportFormat, parseImport } from "../domain/import";
import { checkDirExists } from "../utils/filesystem";

export async function readDestinationImport(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) {
      throw new Error("Choose a CSV or JSON file.");
    }
    const content = await file.readFile("utf8");
    return parseImport(content, detectImportFormat(path, content));
  } finally {
    await file.close();
  }
}

export async function verifyImportFolders(changes: readonly DestinationChange[]) {
  for (const { after } of changes) {
    if (after && !(await checkDirExists(after.path))) {
      throw new Error(`The folder “${after.name}” is no longer available. Preview the file again before importing.`);
    }
  }
}

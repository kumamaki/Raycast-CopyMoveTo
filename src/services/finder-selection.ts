import { getSelectedFinderItems } from "@raycast/api";
import { constants } from "node:fs";
import { access } from "node:fs/promises";

import { checkDirExists } from "../utils/filesystem";

export async function getFinderSelection(): Promise<string[]> {
  const items = await getSelectedFinderItems();
  return items.map((item) => item.path);
}

export async function isAccessibleFolder(path: string): Promise<boolean> {
  if (!(await checkDirExists(path))) return false;
  try {
    await access(path, constants.R_OK | constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

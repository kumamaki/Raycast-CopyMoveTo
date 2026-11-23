import { realpathSync } from "node:fs";
import { normalizeDirectoryPath, type DirectoryPathKey } from "../domain/destination";

export function createDirectoryPathKey(): DirectoryPathKey {
  const keys = new Map<string, string>();
  return (path) => {
    const cached = keys.get(path);
    if (cached !== undefined) return cached;

    let key: string;
    try {
      key = normalizeDirectoryPath(realpathSync.native(path));
    } catch {
      key = normalizeDirectoryPath(path);
    }
    keys.set(path, key);
    return key;
  };
}

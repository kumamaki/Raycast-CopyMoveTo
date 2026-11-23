import { lstat } from "node:fs/promises";
import { basename } from "node:path";
import { checkExistence, copy, move, transferNew } from "../utils/filesystem";

interface Options {
  mode: "copy" | "move";
  conflictAction: "prompt" | "overwrite" | "skip" | "rename";
  confirmOverwrite: (name: string) => Promise<boolean>;
  beforeTransfer: () => Promise<void>;
}

export async function transferSelection(paths: readonly string[], directory: string, options: Options) {
  let files = 0;
  let folders = 0;
  for (const source of paths) {
    const info = await lstat(source);
    if (!info.isDirectory() && !info.isFile() && !info.isSymbolicLink()) {
      throw new Error(`Unsupported file type: ${source}`);
    }
    const conflict = (await checkExistence(source, directory)) ? options.conflictAction : undefined;
    if (conflict === "skip") continue;
    if (conflict === "prompt" && !(await options.confirmOverwrite(basename(source)))) continue;

    await options.beforeTransfer();
    if (conflict === "overwrite" || conflict === "prompt") {
      await (options.mode === "move" ? move : copy)(source, directory);
    } else {
      await transferNew(source, directory, options.mode, conflict === "rename");
    }
    if (info.isDirectory()) folders += 1;
    else files += 1;
  }
  return { files, folders };
}

import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { createKeepBothPath } from "../domain/file-conflicts";

export async function checkDirExists(dirPath: string) {
  try {
    const stat = await fs.stat(dirPath);
    return stat.isDirectory();
  } catch (error) {
    return false;
  }
}

type FileOperation = "copy" | "move";

async function transfer(source: string, directory: string, operation: FileOperation): Promise<void> {
  const target = path.join(directory, path.basename(source));
  await assertSafeTarget(source, target);
  try {
    await transferToPath(source, target, operation);
  } catch (error) {
    throw new Error(
      `Failed to ${operation} ${source} to ${target}: ${error instanceof Error ? error.message : "Unknown error"}`,
      { cause: error },
    );
  }
}

async function transferToPath(source: string, target: string, operation: FileOperation): Promise<void> {
  const sourceInfo = await fs.lstat(source);
  const targetInfo = await lstatIfExists(target);
  if (targetInfo && (sourceInfo.mode & constants.S_IFMT) !== (targetInfo.mode & constants.S_IFMT)) {
    throw new Error(`Source and destination types differ at "${target}".`);
  }

  if (sourceInfo.isDirectory()) {
    if (!targetInfo) await fs.mkdir(target);
    for (const name of await fs.readdir(source)) {
      await transferToPath(path.join(source, name), path.join(target, name), operation);
    }
    if (operation === "move") await fs.rmdir(source);
  } else if (sourceInfo.isFile() || sourceInfo.isSymbolicLink()) {
    if (operation === "move") {
      await fs.rename(source, target);
    } else if (sourceInfo.isSymbolicLink()) {
      await fs.symlink(await fs.readlink(source), target);
    } else {
      await fs.copyFile(source, target);
    }
  } else {
    throw new Error(`Source is neither a file, directory, nor a symbolic link: ${source}`);
  }
}

export async function copy(source: string, destination: string): Promise<void> {
  return transfer(source, destination, "copy");
}

export async function move(source: string, destination: string): Promise<void> {
  return transfer(source, destination, "move");
}

export async function transferNew(
  source: string,
  directory: string,
  operation: FileOperation,
  keepBoth = false,
): Promise<void> {
  const desiredTarget = path.join(directory, path.basename(source));
  const target = keepBoth ? await createKeepBothPath(desiredTarget, pathExists) : desiredTarget;
  await assertSafeTarget(source, target);
  const info = await fs.lstat(source);
  if (operation === "move") {
    await moveToUnoccupiedPath(source, target, info.isDirectory());
    return;
  }

  const options = {
    recursive: true,
    force: false,
    errorOnExist: true,
    mode: constants.COPYFILE_EXCL,
    verbatimSymlinks: true,
    preserveTimestamps: true,
  };
  if (info.isDirectory()) {
    // Claim the name before copying and leave the directory writable until it is populated.
    await fs.mkdir(target, { mode: 0o700 });
    for (const name of await fs.readdir(source)) {
      await fs.cp(path.join(source, name), path.join(target, name), options);
    }
    await fs.utimes(target, info.atime, info.mtime);
    await fs.chmod(target, info.mode & 0o7777);
  } else {
    await fs.cp(source, target, options);
  }
}

async function moveToUnoccupiedPath(source: string, target: string, directory: boolean) {
  if (directory) {
    await fs.mkdir(target, { mode: 0o700 });
  } else {
    await (await fs.open(target, "wx", 0o600)).close();
  }
  const reservation = await fs.lstat(target);
  async function stillReserved() {
    const current = await fs.lstat(target);
    return (
      current.dev === reservation.dev &&
      current.ino === reservation.ino &&
      current.ctimeMs === reservation.ctimeMs &&
      current.mtimeMs === reservation.mtimeMs &&
      current.size === reservation.size
    );
  }

  try {
    if (!(await stillReserved())) throw new Error("The target changed before the move.");
    // Rename moves the source as it exists now, including files added during the operation.
    await fs.rename(source, target);
  } catch (error) {
    try {
      if (await stillReserved()) {
        if (directory) await fs.rmdir(target);
        else await fs.unlink(target);
      }
    } catch (cleanupError) {
      if ((cleanupError as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new AggregateError(
          [error, cleanupError],
          `Move failed and the reserved target could not be removed: ${target}`,
        );
      }
    }
    throw error;
  }
}

async function assertSafeTarget(source: string, target: string) {
  const sourceItem = path.join(await fs.realpath(path.dirname(source)), path.basename(source));
  const targetItem = path.join(await fs.realpath(path.dirname(target)), path.basename(target));
  const relative = path.relative(sourceItem, targetItem);
  if (!relative || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`))) {
    throw new Error("The destination is the selected item or is inside it.");
  }

  const [sourceStat, targetStat] = await Promise.all([fs.lstat(sourceItem), lstatIfExists(targetItem)]);
  if (sourceStat.dev === targetStat?.dev && sourceStat.ino === targetStat.ino) {
    throw new Error("The destination is the selected item.");
  }
}

async function lstatIfExists(candidate: string) {
  try {
    return await fs.lstat(candidate);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

async function pathExists(candidate: string): Promise<boolean> {
  return (await lstatIfExists(candidate)) !== undefined;
}

export async function checkExistence(sourceFilePath: string, destinationDir: string) {
  return pathExists(path.join(destinationDir, path.basename(sourceFilePath)));
}

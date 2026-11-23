import { join, parse } from "node:path";

export function numberedCopyPath(desiredPath: string, copyNumber: number): string {
  if (copyNumber === 0) {
    return desiredPath;
  }
  const { dir, name, ext } = parse(desiredPath);
  const suffix = copyNumber === 1 ? " copy" : ` copy ${copyNumber}`;
  return join(dir, `${name}${suffix}${ext}`);
}

export async function createKeepBothPath(
  desiredPath: string,
  pathExists: (path: string) => Promise<boolean>,
): Promise<string> {
  for (let copy = 0; ; copy += 1) {
    const candidate = numberedCopyPath(desiredPath, copy);
    if (!(await pathExists(candidate))) {
      return candidate;
    }
  }
}

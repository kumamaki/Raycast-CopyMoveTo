import { strict as assert } from "node:assert";
import {
  access,
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { transferSelection } from "../src/services/file-selection-transfer";
import { copy, move, transferNew } from "../src/utils/filesystem";

test("Keep Both copies or moves to a distinct target and leaves the original target intact", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "copymoveto-conflict-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const destination = join(root, "target");
  await mkdir(destination);
  const source = join(root, "Test.txt");
  const original = join(destination, "Test.txt");
  await writeFile(source, "selected");
  await writeFile(original, "existing");

  await assert.rejects(transferNew(source, destination, "copy"), { code: "ERR_FS_CP_EEXIST" });
  await transferNew(source, destination, "copy", true);
  const sourceInode = (await lstat(source)).ino;
  await transferNew(source, destination, "move", true);

  assert.equal((await lstat(join(destination, "Test copy 2.txt"))).ino, sourceInode);
  assert.equal(await readFile(original, "utf8"), "existing");
  assert.equal(await readFile(join(destination, "Test copy.txt"), "utf8"), "selected");
  assert.equal(await readFile(join(destination, "Test copy 2.txt"), "utf8"), "selected");
  await assert.rejects(access(source), { code: "ENOENT" });
});

test("Keep Both moves a whole directory under the numbered name", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "copymoveto-folder-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "Selected");
  const destination = join(root, "Target");
  await mkdir(source);
  await mkdir(join(destination, "Selected"), { recursive: true });
  await writeFile(join(source, "item.txt"), "selected");

  await transferNew(source, destination, "move", true);

  assert.equal(await readFile(join(destination, "Selected copy", "item.txt"), "utf8"), "selected");
  await assert.rejects(access(join(destination, "Selected", "item.txt")), { code: "ENOENT" });
  await assert.rejects(access(source), { code: "ENOENT" });
});

test("overwrite cannot move a selection onto itself or copy it into a descendant", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "copymoveto-same-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "Selected");
  const child = join(source, "Child");
  await mkdir(child, { recursive: true });
  await writeFile(join(source, "item.txt"), "selected");

  await assert.rejects(move(source, root), /selected item/);
  await assert.rejects(copy(source, child), /inside it/);
  assert.equal(await readFile(join(source, "item.txt"), "utf8"), "selected");
});

test("a read-only source folder can be copied with its contents and mode", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "copymoveto-mode-"));
  const source = join(root, "Selected");
  const destination = join(root, "Target");
  const target = join(destination, "Selected");
  context.after(async () => {
    await Promise.allSettled([chmod(source, 0o700), chmod(target, 0o700)]);
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(source);
  await mkdir(destination);
  await writeFile(join(source, "item.txt"), "selected");
  await chmod(source, 0o555);

  await transferNew(source, destination, "copy");

  assert.equal(await readFile(join(target, "item.txt"), "utf8"), "selected");
  assert.equal((await stat(target)).mode & 0o777, 0o555);
});

test("a dangling symlink is copied and counted as a file", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "copymoveto-link-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "link");
  const destination = join(root, "Target");
  await mkdir(destination);
  await symlink("unavailable", source);

  const result = await transferSelection([source], destination, {
    mode: "copy",
    conflictAction: "prompt",
    beforeTransfer: async () => {},
    confirmOverwrite: async () => false,
  });

  assert.deepEqual(result, { files: 1, folders: 0 });
  assert.equal(await readlink(join(destination, "link")), "unavailable");
});

test("a file conflict respects skip, cancelled prompt, and confirmed overwrite", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "copymoveto-prompt-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "Selected.txt");
  const destination = join(root, "Target");
  const target = join(destination, "Selected.txt");
  await mkdir(destination);
  await writeFile(source, "selected");
  await writeFile(target, "existing");
  let confirmations = 0;
  const skip = () => {
    confirmations += 1;
    return Promise.resolve(false);
  };
  const options = { mode: "copy", beforeTransfer: async () => {} } as const;

  for (const conflictAction of ["skip", "prompt"] as const) {
    const result = await transferSelection([source], destination, {
      ...options,
      conflictAction,
      confirmOverwrite: skip,
    });
    assert.deepEqual(result, { files: 0, folders: 0 });
    assert.equal(await readFile(target, "utf8"), "existing");
  }
  assert.equal(confirmations, 1);

  const result = await transferSelection([source], destination, {
    ...options,
    conflictAction: "prompt",
    confirmOverwrite: async () => true,
  });
  assert.deepEqual(result, { files: 1, folders: 0 });
  assert.equal(await readFile(target, "utf8"), "selected");
});

for (const [operation, transfer] of [
  ["copy", copy],
  ["move", move],
] as const) {
  test(`${operation} merges an existing nested folder at its exact path`, async (context) => {
    const root = await mkdtemp(join(tmpdir(), "copymoveto-merge-"));
    context.after(() => rm(root, { recursive: true, force: true }));
    const source = join(root, "Selected");
    const destination = join(root, "Target");
    const target = join(destination, "Selected");
    const sourceNested = join(source, "nested");
    const targetNested = join(target, "nested");
    await mkdir(sourceNested, { recursive: true });
    await mkdir(targetNested, { recursive: true });
    await writeFile(join(sourceNested, "same.txt"), "selected");
    await writeFile(join(targetNested, "same.txt"), "old");
    await writeFile(join(targetNested, "target-only.txt"), "keep");

    await transfer(source, destination);

    assert.equal(await readFile(join(targetNested, "same.txt"), "utf8"), "selected");
    assert.equal(await readFile(join(targetNested, "target-only.txt"), "utf8"), "keep");
    await assert.rejects(access(join(targetNested, "nested")), { code: "ENOENT" });
    if (operation === "copy") {
      assert.equal(await readFile(join(sourceNested, "same.txt"), "utf8"), "selected");
    } else {
      await assert.rejects(access(source), { code: "ENOENT" });
    }
  });
}

test("overwrite refuses a symlink in place of a nested destination directory", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "copymoveto-merge-symlink-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "Selected");
  const destination = join(root, "Target");
  const external = join(root, "External");
  const link = join(destination, "Selected", "nested");
  await mkdir(join(source, "nested"), { recursive: true });
  await mkdir(join(destination, "Selected"), { recursive: true });
  await mkdir(external);
  await symlink(external, link);
  await writeFile(join(source, "nested", "same.txt"), "selected");
  await writeFile(join(external, "same.txt"), "external");

  await assert.rejects(copy(source, destination), /types differ/);

  assert.equal(await readlink(link), external);
  assert.equal(await readFile(join(external, "same.txt"), "utf8"), "external");
  await assert.rejects(access(join(external, "nested")), { code: "ENOENT" });
});

test("overwrite refuses to copy a file through a destination symlink", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "copymoveto-overwrite-symlink-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "Selected.txt");
  const destination = join(root, "Target");
  const external = join(root, "External.txt");
  const link = join(destination, "Selected.txt");
  await mkdir(destination);
  await writeFile(source, "selected");
  await writeFile(external, "external");
  await symlink(external, link);

  await assert.rejects(copy(source, destination), /types differ/);

  assert.equal(await readlink(link), external);
  assert.equal(await readFile(external, "utf8"), "external");
});

test("overwrite refuses to move a file inside a nested directory of the same name", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "copymoveto-merge-type-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "Selected");
  const destination = join(root, "Target");
  const targetNested = join(destination, "Selected", "nested");
  await mkdir(source);
  await mkdir(targetNested, { recursive: true });
  await writeFile(join(source, "nested"), "selected");
  await writeFile(join(targetNested, "target-only.txt"), "keep");

  await assert.rejects(move(source, destination), /types differ/);

  assert.equal(await readFile(join(source, "nested"), "utf8"), "selected");
  assert.equal(await readFile(join(targetNested, "target-only.txt"), "utf8"), "keep");
  await assert.rejects(access(join(targetNested, "nested")), { code: "ENOENT" });
});

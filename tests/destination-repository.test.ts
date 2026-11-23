import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { Destination } from "../src/domain/destination";
import { createDestinationLock } from "../src/repo/destination-lock";
import { createDestinationRepository, type DestinationStorage } from "../src/repo/destination-storage";

const legacy = {
  name: "Archive",
  directory: "/tmp/Archive ",
  enableCopy: false,
  enableMove: true,
  pinned: true,
};
const archiveRaw = JSON.stringify(legacy, null, 2);

function newDestination(name: string, overrides: Partial<Destination> = {}): Destination {
  return { id: name, name, path: `/tmp/${name}`, keywords: [], copy: true, move: true, pinned: false, ...overrides };
}

function fixture(initial: Record<string, string | number | boolean> = {}) {
  const items = new Map(Object.entries(initial));
  const operations: string[] = [];
  const storage: DestinationStorage = {
    async allItems() {
      return Object.fromEntries(items);
    },
    async getItem(key) {
      return items.get(key);
    },
    async setItem(key, value) {
      operations.push(`set ${key}`);
      items.set(key, value);
    },
    async removeItem(key) {
      operations.push(`remove ${key}`);
      items.delete(key);
    },
  };

  return { items, operations, storage, repo: createDestinationRepository(storage) };
}

test("reads exact legacy paths, disabled flags and pins without changing any keys", async () => {
  const { repo, items, operations } = fixture({
    Archive: archiveRaw,
    Incoming: JSON.stringify({
      name: "Incoming",
      directory: "/tmp/Incoming",
      enableCopy: true,
      enableMove: false,
      pinned: false,
    }),
    setting: true,
    malformed: "{partial",
  });
  const [archive, incoming] = await repo.list();
  assert.deepEqual(archive, {
    id: archive.id,
    name: "Archive",
    path: "/tmp/Archive ",
    keywords: [],
    copy: false,
    move: true,
    pinned: true,
  });
  assert.equal(incoming.move, false);
  assert.notEqual(archive.id, incoming.id);
  assert.deepEqual(await repo.list(), [archive, incoming]);
  assert.deepEqual(operations, []);
  assert.equal(items.get("Archive"), archiveRaw);
  assert.equal(items.get("setting"), true);
  assert.equal(items.get("malformed"), "{partial");
});

test("assigns deterministic distinct IDs even when saved metadata claims the same legacy ID", async () => {
  const first = fixture({ Archive: archiveRaw });
  const [archive] = await first.repo.list();
  const otherRaw = JSON.stringify({ ...legacy, directory: "/tmp/Other", id: archive.id });
  const otherEntries = { Other: otherRaw, OtherDuplicate: otherRaw };
  const left = await fixture({ Archive: archiveRaw, ...otherEntries }).repo.list();
  const right = await fixture({ ...otherEntries, Archive: archiveRaw }).repo.list();
  assert.deepEqual(left, right);
  assert.equal(new Set(left.map(({ id }) => id)).size, 3);
  assert.equal(left[1].id, archive.id);
});

test("renames the actual legacy key and preserves fields understood by older versions", async () => {
  const { repo, items, operations } = fixture({ "Old key": archiveRaw, unrelated: "keep" });
  const [before] = await repo.list();
  const after = { ...before, name: "Renamed", move: false, keywords: ["work"] };
  await repo.applyChanges([{ before, after }]);
  assert.deepEqual(operations, ["set Renamed", "remove Old key"]);
  assert.equal(items.get("unrelated"), "keep");
  assert.deepEqual(JSON.parse(String(items.get("Renamed"))), {
    ...legacy,
    name: "Renamed",
    enableMove: false,
    id: before.id,
    keywords: ["work"],
  });
  assert.deepEqual(await repo.list(), [after]);

  await repo.applyChanges([{ before: after }]);
  assert.deepEqual([...items], [["unrelated", "keep"]]);
});

test("edits and deletes the selected legacy duplicate without touching other rows", async () => {
  const secondRaw = JSON.stringify({ ...legacy, name: "archive", pinned: false });
  const { repo, items, operations } = fixture({ First: archiveRaw, Second: secondRaw });
  const [before] = await repo.list();
  const after = { ...before, pinned: false };
  await repo.applyChanges([{ before, after }]);
  assert.equal(items.get("Second"), secondRaw);
  assert.deepEqual(operations, ["set First"]);

  await repo.applyChanges([{ before: after }]);
  assert.deepEqual([...items], [["Second", secondRaw]]);
});

test("rejects a prepared import when the recognized destination snapshot changed", async () => {
  const { repo, items, operations } = fixture({ Archive: archiveRaw });
  const expected = await repo.list();
  const [before] = expected;
  const after = { ...before, pinned: false };
  await repo.applyChanges([{ after: newDestination("Added After Preview") }]);

  await assert.rejects(repo.applyChanges([{ before, after }], expected), /new import preview/);
  assert.deepEqual(operations, ["set Added After Preview"]);
  assert.equal(items.get("Archive"), archiveRaw);
});

test("rejects an outdated edit and refuses to overwrite an opaque item at a new destination key", async () => {
  const { repo, items, operations } = fixture({ Archive: archiveRaw, Occupied: "unrecognized" });
  const [before] = await repo.list();
  const laterRaw = JSON.stringify({ ...legacy, pinned: false });
  items.set("Archive", laterRaw);

  await assert.rejects(repo.applyChanges([{ before, after: { ...before, name: "New" } }]), /changed or was removed/);
  await assert.rejects(repo.applyChanges([{ after: newDestination("Occupied") }]), /storage key.*occupied/);
  assert.equal(items.get("Archive"), laterRaw);
  assert.equal(items.get("Occupied"), "unrecognized");
  assert.deepEqual(operations, []);
});

test("revalidates same-process concurrent writes and rejects batch duplicates before touching storage", async () => {
  const { repo, operations } = fixture();
  const left = newDestination("Left");
  const right = newDestination("Right", { path: `${left.path}/` });
  await assert.rejects(repo.applyChanges([{ after: left }, { after: right }]), /conflicts.*path/);
  assert.deepEqual(operations, []);

  const results = await Promise.allSettled([
    repo.applyChanges([{ after: left }]),
    repo.applyChanges([{ after: right }]),
  ]);
  assert.deepEqual(
    results.map(({ status }) => status),
    ["fulfilled", "rejected"],
  );
  assert.deepEqual(await repo.list(), [left]);
  assert.deepEqual(operations, ["set Left"]);
});

test("restores exact legacy bytes and removes inserted rows after a partial write failure", async () => {
  const { repo, storage, items, operations } = fixture({ Archive: archiveRaw, unrelated: true });
  const [before] = await repo.list();
  const setItem = storage.setItem;
  storage.setItem = async (key, value) => {
    await setItem(key, value);
    if (key === "Failure") {
      throw new Error("simulated write failure after storage accepted it");
    }
  };

  await assert.rejects(
    repo.applyChanges([{ before, after: { ...before, pinned: false } }, { after: newDestination("Failure") }]),
    /simulated write failure/,
  );
  assert.deepEqual(operations, ["set Archive", "set Failure", "remove Failure", "set Archive"]);
  assert.deepEqual(
    [...items],
    [
      ["Archive", archiveRaw],
      ["unrelated", true],
    ],
  );
});

test("keeps the old key if removing it after a rename fails", async () => {
  const { repo, storage, items } = fixture({ Archive: archiveRaw });
  const [before] = await repo.list();
  const removeItem = storage.removeItem;
  storage.removeItem = async (key) => {
    if (key === "Archive") {
      throw new Error("simulated remove failure");
    }
    await removeItem(key);
  };

  await assert.rejects(repo.applyChanges([{ before, after: { ...before, name: "Renamed" } }]), /remove failure/);
  assert.deepEqual([...items], [["Archive", archiveRaw]]);
});

test("checks a destination's raw storage key again just before writing", async () => {
  const { repo, storage, items, operations } = fixture({ Archive: archiveRaw });
  const [before] = await repo.list();
  const laterRaw = JSON.stringify({ ...legacy, pinned: false });
  const allItems = storage.allItems;
  storage.allItems = async () => {
    const snapshot = await allItems();
    items.set("Archive", laterRaw);
    return snapshot;
  };

  await assert.rejects(repo.applyChanges([{ before, after: { ...before, move: false } }]), /changed while saving/);
  assert.equal(items.get("Archive"), laterRaw);
  assert.deepEqual(operations, []);
});

test("preserves concurrent changes and reports a rollback conflict", async () => {
  const { repo, storage, items } = fixture({ Archive: archiveRaw });
  const [before] = await repo.list();
  const concurrentRaw = JSON.stringify({ ...legacy, directory: "/tmp/Concurrent" });
  const setItem = storage.setItem;
  storage.setItem = async (key, value) => {
    if (key === "Failure") {
      items.set("Archive", concurrentRaw);
      throw new Error("simulated write failure");
    }
    await setItem(key, value);
  };

  await assert.rejects(
    repo.applyChanges([{ before, after: { ...before, pinned: false } }, { after: newDestination("Failure") }]),
    { name: "AggregateError", message: /Could not restore all destinations.*changed during the rollback/ },
  );
  assert.deepEqual([...items], [["Archive", concurrentRaw]]);
});

test("reports storage errors encountered while restoring an earlier write", async () => {
  const { repo, storage, items } = fixture({ Archive: archiveRaw });
  const [before] = await repo.list();
  const setItem = storage.setItem;
  storage.setItem = async (key, value) => {
    if (key === "Failure") {
      throw new Error("simulated write failure");
    }
    if (value === archiveRaw) {
      throw new Error("simulated restore failure");
    }
    await setItem(key, value);
  };

  await assert.rejects(
    repo.applyChanges([{ before, after: { ...before, pinned: false } }, { after: newDestination("Failure") }]),
    { name: "AggregateError", message: /Could not restore all destinations.*simulated restore failure/ },
  );
  assert.equal(JSON.parse(String(items.get("Archive"))).pinned, false);
});

test("recognizes a saved folder across symlink aliases while preserving its stored path", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "copymoveto-folders-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const folder = join(root, "Folder");
  const alias = join(root, "Alias");
  await mkdir(folder);
  await symlink(folder, alias);
  const saved = JSON.stringify({ ...legacy, directory: alias });
  const { items, repo } = fixture({ Archive: saved });

  await assert.rejects(
    repo.applyChanges([{ after: newDestination("Duplicate", { path: folder }) }]),
    /conflicts.*path/,
  );
  assert.equal((await repo.list())[0].path, alias);
  assert.equal(items.get("Archive"), saved);
});

test("separate repositories serialize the same storage with a macOS file lock", async (context) => {
  const supportPath = await mkdtemp(join(tmpdir(), "copymoveto-storage-"));
  context.after(() => rm(supportPath, { recursive: true, force: true }));
  const { storage, operations } = fixture({ Archive: archiveRaw });
  const firstRepo = createDestinationRepository(storage, createDestinationLock(supportPath));
  const secondRepo = createDestinationRepository(storage, createDestinationLock(supportPath, 0));
  const [before] = await firstRepo.list();
  const firstAfter = { ...before, pinned: false };
  const secondAfter = { ...before, move: false };
  let notifyWriting!: () => void;
  let allowWrite!: () => void;
  const writing = new Promise<void>((resolve) => {
    notifyWriting = resolve;
  });
  const continueWrite = new Promise<void>((resolve) => {
    allowWrite = resolve;
  });
  const set = storage.setItem;
  storage.setItem = async (key, value) => {
    notifyWriting();
    await continueWrite;
    await set(key, value);
  };

  const first = firstRepo.applyChanges([{ before, after: firstAfter }]);
  try {
    await Promise.race([writing, first]);
    await assert.rejects(secondRepo.applyChanges([{ before, after: secondAfter }]), /Another CopyMoveTo command/);
    await assert.rejects(secondRepo.list(), /Another CopyMoveTo command/);
    assert.deepEqual(operations, []);
  } finally {
    allowWrite();
    await first;
  }

  await assert.rejects(secondRepo.applyChanges([{ before, after: secondAfter }]), /changed or was removed/);
  assert.deepEqual(await secondRepo.list(), [firstAfter]);
  assert.deepEqual(operations, ["set Archive"]);

  await secondRepo.applyChanges([{ before: firstAfter, after: { ...firstAfter, move: false } }]);
  assert.deepEqual(await firstRepo.list(), [{ ...firstAfter, move: false }]);
});

test("the compatibility helper uses the same macOS lock when lockf is unavailable", async (context) => {
  const supportPath = await mkdtemp(join(tmpdir(), "copymoveto-storage-"));
  context.after(() => rm(supportPath, { recursive: true, force: true }));
  const standardLock = createDestinationLock(supportPath, 0);
  const fallbackLock = createDestinationLock(supportPath, 0, join(supportPath, "missing-lockf"));
  const unused = async () => assert.fail("both implementations cannot hold the lock at once");

  await standardLock(async () => {
    await assert.rejects(fallbackLock(unused), /Another CopyMoveTo command/);
  });
  await fallbackLock(async () => {
    await assert.rejects(standardLock(unused), /Another CopyMoveTo command/);
  });
});

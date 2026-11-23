import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { type Destination, type DestinationChange, findDuplicateFields, isRecord } from "../domain/destination";
import { createDirectoryPathKey } from "../services/directory-path";

type StorageValue = string | number | boolean;

export interface DestinationStorage {
  allItems(): Promise<Record<string, StorageValue>>;
  getItem(key: string): Promise<StorageValue | undefined>;
  setItem(key: string, value: StorageValue): Promise<void>;
  removeItem(key: string): Promise<void>;
}

type StoredDestination = {
  key: string;
  raw: string;
  record: Record<string, unknown>;
  destination: Destination;
};

type Write = {
  key: string;
  previous: string | undefined;
  next: string | undefined;
};

type DestinationLock = <T>(operation: () => Promise<T>) => Promise<T>;

export function createDestinationRepository(
  storage: DestinationStorage,
  withLock: DestinationLock = (operation) => operation(),
) {
  let pending = Promise.resolve();

  return {
    async list(): Promise<Destination[]> {
      await pending;
      return withLock(async () => readDestinations(await storage.allItems()).map(({ destination }) => destination));
    },

    applyChanges(changes: readonly DestinationChange[], expected?: readonly Destination[]): Promise<void> {
      const operation = pending.then(() =>
        withLock(async () => {
          const items = await storage.allItems();
          const writes = prepareWrites(items, changes, expected);
          await applyWrites(storage, writes);
        }),
      );

      pending = operation.catch(() => {});
      return operation;
    },
  };
}

function readDestinations(items: Record<string, StorageValue>): StoredDestination[] {
  const rows = Object.keys(items)
    .sort()
    .flatMap((key) => {
      const row = readDestination(key, items[key]);
      return row ? [row] : [];
    });
  const idOwners = new Map<string, string>();
  for (const { key, destination } of rows) {
    if (destination.id && !idOwners.has(destination.id)) {
      idOwners.set(destination.id, key);
    }
  }

  for (const { key, destination } of rows) {
    if (idOwners.get(destination.id) === key) {
      continue;
    }
    const base = `legacy-${createHash("sha256").update(key).digest("hex")}`;
    let id = base;
    for (let suffix = 2; idOwners.has(id); suffix += 1) {
      id = `${base}-${suffix}`;
    }
    idOwners.set(id, key);
    destination.id = id;
  }

  return rows;
}

function readDestination(key: string, raw: StorageValue): StoredDestination | undefined {
  if (typeof raw !== "string") {
    return;
  }
  let record: unknown;
  try {
    record = JSON.parse(raw);
  } catch {
    return;
  }
  if (
    !isRecord(record) ||
    typeof record.name !== "string" ||
    typeof record.directory !== "string" ||
    typeof record.enableCopy !== "boolean" ||
    typeof record.enableMove !== "boolean" ||
    typeof record.pinned !== "boolean"
  ) {
    return;
  }

  return {
    key,
    raw,
    record,
    destination: {
      id: typeof record.id === "string" && record.id.trim() ? record.id : "",
      name: record.name,
      path: record.directory,
      keywords:
        Array.isArray(record.keywords) && record.keywords.every((keyword) => typeof keyword === "string")
          ? record.keywords
          : [],
      copy: record.enableCopy,
      move: record.enableMove,
      pinned: record.pinned,
    },
  };
}

function prepareWrites(
  items: Record<string, StorageValue>,
  changes: readonly DestinationChange[],
  expected?: readonly Destination[],
): Write[] {
  const current = readDestinations(items);
  const currentById = new Map(current.map((row) => [row.destination.id, row]));
  if (
    expected &&
    (expected.length !== current.length ||
      expected.some((destination) => !isDeepStrictEqual(destination, currentById.get(destination.id)?.destination)))
  ) {
    throw new Error("Saved destinations changed. Open a new import preview.");
  }

  const pathKey = createDirectoryPathKey();
  const allDestinations = current.map(({ destination }) => destination);
  const planned: Destination[] = [];
  const usedIds = new Set<string>();
  const writes = new Map<string, Write>();

  for (const { before, after } of changes) {
    const id = before?.id ?? after?.id;
    if (!id || usedIds.has(id) || (before && after && before.id !== after.id)) {
      throw new Error("Destination changes must identify each destination once.");
    }
    usedIds.add(id);

    const row = currentById.get(id);
    if (before && (!row || !isDeepStrictEqual(before, row.destination))) {
      throw new Error(`"${before.name}" changed or was removed. Refresh the destination list and try again.`);
    }
    if (after && !isDeepStrictEqual(before, after)) {
      const unchanged = before ? findDuplicateFields(after, [before], undefined, pathKey) : [];
      const conflicts = findDuplicateFields(after, [...allDestinations, ...planned], before?.id, pathKey).filter(
        (field) => !unchanged.includes(field),
      );
      if (conflicts.length > 0) {
        throw new Error(`"${after.name}" conflicts with a saved or pending destination (${conflicts.join(", ")}).`);
      }

      const key = row && before?.name === after.name ? row.key : after.name;
      if (writes.has(key) || (Object.hasOwn(items, key) && key !== row?.key)) {
        throw new Error(`The storage key for "${after.name}" is occupied.`);
      }
      const next = JSON.stringify({
        ...row?.record,
        name: after.name,
        directory: after.path,
        enableCopy: after.copy,
        enableMove: after.move,
        pinned: after.pinned,
        id: after.id,
        keywords: after.keywords,
      });
      writes.set(key, { key, previous: key === row?.key ? row.raw : undefined, next });
      planned.push(after);
    }

    if (row && (!after || (after.name !== before?.name && row.key !== after.name))) {
      if (writes.has(row.key)) {
        throw new Error(`The storage key for "${row.destination.name}" is already part of this change.`);
      }
      writes.set(row.key, { key: row.key, previous: row.raw, next: undefined });
    }
  }

  return [...writes.values()];
}

async function applyWrites(storage: DestinationStorage, writes: readonly Write[]): Promise<void> {
  const attempted: Write[] = [];
  try {
    for (const write of writes) {
      // Other builds may bypass the lock. Check the raw value before mutating it.
      if ((await storage.getItem(write.key)) !== write.previous) {
        throw new Error(`Destination "${write.key}" changed while saving.`);
      }
      attempted.push(write);
      await writeValue(storage, write.key, write.next);
    }
  } catch (error) {
    const rollbackErrors: unknown[] = [];
    for (const { key, previous, next } of attempted.reverse()) {
      try {
        const current = await storage.getItem(key);
        if (current === previous) {
          continue;
        }
        if (current !== next) {
          throw new Error(`Destination "${key}" changed during the rollback.`);
        }
        await writeValue(storage, key, previous);
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }
    if (rollbackErrors.length > 0) {
      const details = rollbackErrors.map((failure) => (failure instanceof Error ? failure.message : String(failure)));
      throw new AggregateError([error, ...rollbackErrors], `Could not restore all destinations. ${details.join(" ")}`);
    }
    throw error;
  }
}

function writeValue(storage: DestinationStorage, key: string, value: string | undefined): Promise<void> {
  return value === undefined ? storage.removeItem(key) : storage.setItem(key, value);
}

import { isAbsolute, normalize, parse, sep } from "node:path";

export interface Destination {
  id: string;
  name: string;
  path: string;
  keywords: string[];
  copy: boolean;
  move: boolean;
  pinned: boolean;
}

export type DestinationDraft = Omit<Destination, "id"> & { id?: string };

export interface DestinationChange {
  before?: Destination;
  after?: Destination;
}

export interface ValidationResult<T> {
  value?: T;
  errors: string[];
}

export function normalizeKeywords(keywords: readonly string[]): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];

  for (const keyword of keywords) {
    const value = keyword.trim();
    const key = value.toLocaleLowerCase();
    if (value && !seen.has(key)) {
      seen.add(key);
      normalized.push(value);
    }
  }

  return normalized;
}

export function validateDestinationDraft(draft: DestinationDraft): ValidationResult<DestinationDraft> {
  const errors: string[] = [];
  if (!draft.name.trim()) {
    errors.push("Name is required.");
  }
  if (!draft.path.trim()) {
    errors.push("Path is required.");
  } else if (!isAbsolute(draft.path)) {
    errors.push("Path must be absolute.");
  } else if (draft.path.includes("\0")) {
    errors.push("Path contains an invalid character.");
  }
  if (draft.id !== undefined && !draft.id.trim()) {
    errors.push("ID must not be empty when provided.");
  }

  return errors.length > 0 ? { errors } : { value: draft, errors };
}

export function sortDestinations(destinations: readonly Destination[]): Destination[] {
  return [...destinations].sort(
    (left, right) =>
      Number(right.pinned) - Number(left.pinned) ||
      left.name.localeCompare(right.name, undefined, { sensitivity: "base" }) ||
      left.path.localeCompare(right.path),
  );
}

export type DuplicateField = "id" | "name" | "path";
export type DirectoryPathKey = (path: string) => string;

export function findDuplicateFields(
  candidate: Pick<Destination, "id" | "name" | "path">,
  destinations: readonly Destination[],
  ignoreId?: string,
  pathKey: DirectoryPathKey = normalizeDirectoryPath,
): DuplicateField[] {
  const fields = new Set<DuplicateField>();
  const candidateName = candidate.name.toLocaleLowerCase();
  const candidatePath = pathKey(candidate.path);

  for (const destination of destinations) {
    if (destination.id === ignoreId) {
      continue;
    }
    if (destination.id === candidate.id) {
      fields.add("id");
    }
    if (destination.name.toLocaleLowerCase() === candidateName) {
      fields.add("name");
    }
    if (pathKey(destination.path) === candidatePath) {
      fields.add("path");
    }
  }

  return [...fields];
}

export function normalizeDirectoryPath(path: string): string {
  const normalized = normalize(path);
  const root = parse(normalized).root;
  return normalized === root ? normalized : normalized.replace(new RegExp(`${escapeRegExp(sep)}+$`), "");
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

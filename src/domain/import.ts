import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import {
  type Destination,
  type DestinationChange,
  type DestinationDraft,
  type DirectoryPathKey,
  findDuplicateFields,
  isRecord,
  normalizeDirectoryPath,
  normalizeKeywords,
  validateDestinationDraft,
} from "./destination";
import { CsvParseError, parseCsv, restoreSpreadsheetText } from "./csv";
import { DESTINATION_CSV_HEADERS, DESTINATION_CSV_MARKER } from "./destination-csv";

export type ImportFormat = "csv" | "json";
export type ImportStatus = "valid" | "invalid" | "duplicate" | "missing-folder";
export type ImportConflictStrategy = "skip" | "replace";

export interface ParsedImportEntry {
  sourceIndex: number;
  sourceLabel: string;
  draft?: DestinationDraft;
  errors: string[];
}

export interface ParsedImport {
  format: ImportFormat;
  entries: ParsedImportEntry[];
  fatalErrors: string[];
}

export interface ImportPreviewItem {
  sourceIndex: number;
  sourceLabel: string;
  status: ImportStatus;
  messages: string[];
  destination?: Destination;
  replacement?: Destination;
}

export interface ImportPreview {
  format: ImportFormat;
  items: ImportPreviewItem[];
  fatalErrors: string[];
}

export interface ImportCounts {
  valid: number;
  invalid: number;
  duplicate: number;
  missingFolder: number;
}

export interface MergeImportResult {
  changes: DestinationChange[];
  importedCount: number;
  replacedCount: number;
  skippedCount: number;
}

export function detectImportFormat(fileName: string, content: string): ImportFormat {
  const lowerName = fileName.toLocaleLowerCase();
  if (lowerName.endsWith(".json")) {
    return "json";
  }
  if (lowerName.endsWith(".csv")) {
    return "csv";
  }
  const prefix = content.trimStart()[0];
  return prefix === "[" || prefix === "{" ? "json" : "csv";
}

export function parseImport(content: string, format: ImportFormat): ParsedImport {
  return format === "csv" ? parseCsvImport(content) : parseJsonImport(content);
}

export function parseCsvImport(content: string): ParsedImport {
  try {
    const rows = parseCsv(content);
    if (rows.length === 0) {
      return { format: "csv", entries: [], fatalErrors: ["The CSV file is empty."] };
    }

    const headers = rows[0].values.map((header) => header.trim().toLocaleLowerCase());
    const duplicateHeaders = headers.filter((header, index) => headers.indexOf(header) !== index);
    const missingHeaders = ["name", "path"].filter((required) => !headers.includes(required));
    const supportedHeaders: readonly string[] = [...DESTINATION_CSV_HEADERS, DESTINATION_CSV_MARKER];
    const unknownHeaders = headers.filter((header) => !supportedHeaders.includes(header));
    const copyMoveToExport = headers.includes(DESTINATION_CSV_MARKER);
    const fatalErrors: string[] = [];

    if (duplicateHeaders.length > 0) {
      fatalErrors.push(`Duplicate CSV headers: ${[...new Set(duplicateHeaders)].join(", ")}.`);
    }
    if (missingHeaders.length > 0) {
      fatalErrors.push(`Missing required CSV headers: ${missingHeaders.join(", ")}.`);
    }
    if (unknownHeaders.length > 0) {
      fatalErrors.push(`Unknown CSV headers: ${unknownHeaders.join(", ")}.`);
    }
    if (fatalErrors.length > 0) {
      return { format: "csv", entries: [], fatalErrors };
    }

    const entries = rows.slice(1).map((row, index) => {
      const sourceIndex = index + 1;
      const values = Object.fromEntries(
        headers.map((header, column) => {
          const value = row.values[column] ?? "";
          return [header, copyMoveToExport ? restoreSpreadsheetText(value) : value];
        }),
      );
      const errors: string[] = [];
      if (row.values.length !== headers.length) {
        errors.push(`Expected ${headers.length} fields but found ${row.values.length}.`);
      }

      if (copyMoveToExport && values[DESTINATION_CSV_MARKER] !== "") {
        errors.push("The CopyMoveTo format marker column must be empty.");
      }

      const copy = parseBoolean(values.copy, true, "copy", errors);
      const move = parseBoolean(values.move, true, "move", errors);
      const pinned = parseBoolean(values.pinned, false, "pinned", errors);

      return {
        sourceIndex,
        sourceLabel: `CSV line ${row.line}`,
        draft:
          errors.length === 0
            ? {
                id: values.id || undefined,
                name: values.name,
                path: values.path,
                keywords: parseCsvKeywords(values.keywords ?? "", copyMoveToExport),
                copy,
                move,
                pinned,
              }
            : undefined,
        errors,
      };
    });

    return { format: "csv", entries, fatalErrors: [] };
  } catch (error) {
    return {
      format: "csv",
      entries: [],
      fatalErrors: [error instanceof CsvParseError ? error.message : String(error)],
    };
  }
}

export function parseJsonImport(content: string): ParsedImport {
  let value: unknown;
  try {
    value = JSON.parse(content.replace(/^\uFEFF/, "")) as unknown;
  } catch (error) {
    return {
      format: "json",
      entries: [],
      fatalErrors: [`Invalid JSON: ${error instanceof Error ? error.message : String(error)}`],
    };
  }

  if (!Array.isArray(value)) {
    return { format: "json", entries: [], fatalErrors: ["The JSON root must be an array."] };
  }

  const entries = value.map((item, index): ParsedImportEntry => {
    const sourceIndex = index + 1;
    const sourceLabel = `JSON item ${sourceIndex}`;
    if (!isRecord(item)) {
      return { sourceIndex, sourceLabel, errors: ["Entry must be an object."] };
    }

    const errors: string[] = [];
    const name = readString(item.name, "name", errors, true);
    const path = readString(item.path, "path", errors, true);
    const id = readString(item.id, "id", errors, false);
    const keywords = readKeywords(item.keywords, errors);
    const copy = readBoolean(item.copy, "copy", errors, true);
    const move = readBoolean(item.move, "move", errors, true);
    const pinned = readBoolean(item.pinned, "pinned", errors, false);

    return {
      sourceIndex,
      sourceLabel,
      draft:
        errors.length === 0
          ? {
              id: id || undefined,
              name,
              path,
              keywords,
              copy,
              move,
              pinned,
            }
          : undefined,
      errors,
    };
  });

  return { format: "json", entries, fatalErrors: [] };
}

export async function buildImportPreview(
  parsed: ParsedImport,
  existing: readonly Destination[],
  isDirectory: (path: string) => Promise<boolean>,
  createId: () => string = randomUUID,
  pathKey: DirectoryPathKey = normalizeDirectoryPath,
): Promise<ImportPreview> {
  const items: ImportPreviewItem[] = [];
  const earlierCandidates: Destination[] = [];
  const claimedIds = new Set<string>();

  for (const entry of parsed.entries) {
    if (!entry.draft || entry.errors.length > 0) {
      items.push({ ...entry, status: "invalid", messages: entry.errors });
      continue;
    }

    const validation = validateDestinationDraft(entry.draft);
    if (!validation.value) {
      items.push({ ...entry, status: "invalid", messages: validation.errors });
      continue;
    }

    const destination: Destination = {
      ...validation.value,
      id: validation.value.id ?? createId(),
    };
    if (!(await isDirectory(destination.path))) {
      items.push({
        ...entry,
        status: "missing-folder",
        messages: ["Folder does not exist or is not a directory."],
        destination,
      });
      continue;
    }

    const matches = existingMatches(destination, existing, pathKey);
    const [replacement] = matches;
    const duplicatesEarlierEntry =
      findDuplicateFields(destination, earlierCandidates, undefined, pathKey).length > 0 ||
      (replacement !== undefined && claimedIds.has(replacement.id));
    if (matches.length > 1 || duplicatesEarlierEntry) {
      items.push({
        ...entry,
        status: "duplicate",
        messages: [
          matches.length > 1
            ? `Matches multiple saved destinations: ${matches.map(({ name }) => name).join(", ")}. Skipped.`
            : "Conflicts with an earlier import entry. Skipped.",
        ],
        destination,
      });
      continue;
    }

    earlierCandidates.push(destination);
    if (replacement) {
      claimedIds.add(replacement.id);
    }
    items.push({
      ...entry,
      status: replacement ? "duplicate" : "valid",
      messages: replacement ? [`Can replace saved destination “${replacement.name}”.`] : [],
      destination,
      replacement,
    });
  }

  return { format: parsed.format, items, fatalErrors: parsed.fatalErrors };
}

export function countImportStatuses(preview: ImportPreview): ImportCounts {
  return preview.items.reduce<ImportCounts>(
    (counts, item) => {
      if (item.status === "missing-folder") {
        counts.missingFolder += 1;
      } else {
        counts[item.status] += 1;
      }
      return counts;
    },
    { valid: 0, invalid: 0, duplicate: 0, missingFolder: 0 },
  );
}

export function mergeImportedDestinations(
  existing: readonly Destination[],
  preview: ImportPreview,
  strategy: ImportConflictStrategy,
  pathKey: DirectoryPathKey = normalizeDirectoryPath,
): MergeImportResult {
  const changes: DestinationChange[] = [];
  let importedCount = 0;
  let replacedCount = 0;

  for (const item of preview.items) {
    const { destination, replacement } = item;
    const replaces = item.status === "duplicate" && strategy === "replace" && replacement !== undefined;
    if (!destination || (item.status !== "valid" && !replaces)) {
      continue;
    }

    const matches = existingMatches(destination, existing, pathKey);
    if (replaces ? matches.length !== 1 || !isDeepStrictEqual(matches[0], replacement) : matches.length !== 0) {
      throw new Error("Destinations changed since the preview. Reopen the import to review the current destinations.");
    }

    if (replaces) {
      changes.push({ before: replacement, after: { ...destination, id: replacement.id } });
      replacedCount += 1;
    } else {
      changes.push({ after: destination });
      importedCount += 1;
    }
  }

  return { changes, importedCount, replacedCount, skippedCount: preview.items.length - changes.length };
}

function existingMatches(
  candidate: Destination,
  existing: readonly Destination[],
  pathKey: DirectoryPathKey,
): Destination[] {
  return existing.filter((destination) => findDuplicateFields(candidate, [destination], undefined, pathKey).length > 0);
}

function parseCsvKeywords(value: string, copyMoveToExport: boolean): string[] {
  if (copyMoveToExport && value.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed) && parsed.every((keyword) => typeof keyword === "string")) {
        return parsed;
      }
    } catch {
      // A manually edited export can have a literal keyword beginning with a bracket.
    }
  }
  return normalizeKeywords(value.split(";"));
}

function parseBoolean(value: string | undefined, defaultValue: boolean, field: string, errors: string[]): boolean {
  const normalized = value?.trim().toLocaleLowerCase();
  if (!normalized) {
    return defaultValue;
  }
  if (normalized === "true") {
    return true;
  }
  if (normalized === "false") {
    return false;
  }
  errors.push(`${field} must be true or false.`);
  return defaultValue;
}

function readString(value: unknown, field: string, errors: string[], required: boolean): string {
  if (value === undefined && !required) {
    return "";
  }
  if (typeof value !== "string") {
    errors.push(`${field} must be a string.`);
    return "";
  }
  return value;
}

function readBoolean(value: unknown, field: string, errors: string[], defaultValue: boolean): boolean {
  if (value === undefined) {
    return defaultValue;
  }
  if (typeof value !== "boolean") {
    errors.push(`${field} must be a boolean.`);
    return defaultValue;
  }
  return value;
}

function readKeywords(value: unknown, errors: string[]): string[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value) || !value.every((keyword) => typeof keyword === "string")) {
    errors.push("keywords must be an array of strings.");
    return [];
  }
  return value;
}

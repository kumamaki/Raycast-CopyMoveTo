import { protectSpreadsheetText } from "./csv";
import { type Destination, normalizeKeywords } from "./destination";

export const DESTINATION_CSV_MARKER = "copymoveto_csv_v1";
export const DESTINATION_CSV_HEADERS = ["id", "name", "path", "keywords", "copy", "move", "pinned"] as const;

export function serializeDestinationCsv(destinations: readonly Destination[]): string {
  const rows = destinations.map(({ id, name, path, keywords, copy, move, pinned }) =>
    [id, name, path, writeKeywords(keywords), String(copy), String(move), String(pinned), ""].map(csvValue).join(","),
  );
  const header = [...DESTINATION_CSV_HEADERS, DESTINATION_CSV_MARKER].join(",");
  return [header, ...rows, ""].join("\n");
}

function writeKeywords(keywords: readonly string[]): string {
  const joined = keywords.join(";");
  // Keep Folder Routes' semicolon format when it can represent the keywords exactly.
  const needsArray =
    normalizeKeywords(keywords).length !== keywords.length ||
    keywords.some((keyword) => keyword.includes(";") || keyword !== keyword.trim());
  return needsArray || joined.startsWith("[") ? JSON.stringify(keywords) : joined;
}

function csvValue(value: string): string {
  const protectedValue = protectSpreadsheetText(value);
  return /[",\r\n]/.test(protectedValue) ? `"${protectedValue.replaceAll('"', '""')}"` : protectedValue;
}

import type { ObservedToolResult } from "opencode-self-improvement/host";
export type PiContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export function textContent(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n");
}

/** Return replacement content without changing the event or losing image blocks. */
export function appendPull(
  content: readonly PiContent[],
  before: string,
  after: string,
): PiContent[] | undefined {
  if (!after.startsWith(before)) return undefined;
  const suffix = after.slice(before.length);
  if (!suffix) return undefined;
  const next = [...content];
  for (let i = next.length - 1; i >= 0; i--) {
    const part = next[i]!;
    if (part.type === "text") {
      next[i] = { ...part, text: part.text + suffix };
      return next;
    }
  }
  next.push({ type: "text", text: suffix });
  return next;
}

/** Context-stage observations; later context or provider hooks remain opaque. */
export function observedToolResults(
  messages: readonly unknown[],
): ObservedToolResult[] {
  const results: ObservedToolResult[] = [];
  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    const msg = message as Record<string, unknown>;
    if (
      msg.role !== "toolResult" ||
      typeof msg.toolCallId !== "string" ||
      typeof msg.toolName !== "string"
    )
      continue;
    results.push({
      callID: msg.toolCallId,
      tool: msg.toolName,
      text: textContent(msg.content),
    });
  }
  return results;
}

// Final suffixes from OMP 19.2.1 and 19.9.1 pi-utils/src/ar/registry.ts.
// Compound formats such as .tar.gz are covered by the compression suffix.
// OMP routes line selectors on ZIP documents (e.g. .docx) to the converter.
const archivePath =
  /\.(?:zip|jar|war|ear|apk|whl|ipa|xpi|vsix|nupkg|cbz|tar|tgz|tbz2?|txz|tzst|asar|rar|cbr|7z|iso|cab|cpio|rpm|ar|a|lib|deb|lzh|lha|arj|gz|bz2|xz|zst|z|lzma)$/i;

// OMP keeps selectors in input.path, but reports the file it actually read
// separately. Core treats a drive-qualified read as one literal file key.
// Only use the host's own prefix, never guess a filename from the suffix.
export function readArgs(
  input: Record<string, unknown>,
  metadata: Record<string, unknown>,
): Record<string, unknown> {
  const path = input?.path;
  if (typeof path !== "string" || !/^[a-z]:[\\/]/i.test(path)) return input;
  // OMP marks formatted text rows even when raw mode disables prefixes.
  // A path alone can also identify a SQLite table, row or video frame.
  if (typeof metadata.rowPrefixes !== "boolean") return input;
  const meta = metadata.meta as
    | { source?: { type?: unknown; value?: unknown } }
    | undefined;
  const source = meta?.source;
  if (
    source?.type !== "path" ||
    typeof source.value !== "string" ||
    source.value.length <= 3 ||
    !path.startsWith(source.value + ":")
  )
    return input;
  // In-memory text reports a resolved path instead of the on-disk size.
  // Keep editor buffers and converted documents, but a.tar:55 can name
  // a literal member whose resolved path and source both point to a.tar.
  const { fileSize, resolvedPath } = metadata;
  if (fileSize === undefined) {
    if (resolvedPath !== source.value || archivePath.test(source.value)) return input;
  } else if (
    typeof fileSize !== "number" ||
    !Number.isSafeInteger(fileSize) ||
    fileSize < 0
  ) {
    return input;
  }

  // OMP 19.2.1 splitPathAndSel accepts repeated colons after commas, raw
  // per range and (only in a list) a colon in place of the range dash.
  const parts = path.slice(source.value.length + 1).split(",");
  const range = /^(?:-\d+|L?\d+(?:(?:-|\.\.)(?:L?\d+)?|\+L?\d+)?)$/i;
  const raw = parts.length > 1 ? /^raw:|:raw$/gi : /^raw:|:raw$/i;
  const isRange = parts.every((part, index) => {
    const chunk = index > 0 && part.startsWith(":") ? part.slice(1) : part;
    const lines = chunk.replace(raw, "");
    return range.test(lines) || (parts.length > 1 && /^\d+:\d+$/.test(lines));
  });
  return isRange ? { ...input, path: source.value } : input;
}

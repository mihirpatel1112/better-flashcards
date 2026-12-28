export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  let binary = "";
  const bytes = new Uint8Array(buffer);
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary);
}

export function arraysEqual(a: string[], b: string[]) {
  if (a === b) return true;
  if (a == null || b == null) return false;
  if (a.length !== b.length) return false;

  a.sort();
  b.sort();

  for (let i = 0; i < a.length; ++i) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function escapeMarkdown(string: string, skips: string[] = []) {
  const replacements: Array<[RegExp, string, string]> = [
    // [/\*/g, "\\*", "asterisks"],
    [/#/g, "#", "number signs"],
    // [/\//g, "\\/", "slashes"],
    [/\\/g, "\\\\", "backslash"],
    [/\(/g, "\\(", "parentheses"],
    [/\)/g, "\\)", "parentheses"],
    [/\[/g, "\\[", "square brackets"],
    [/\]/g, "\\]", "square brackets"],
    [/</g, "&lt;", "angle brackets"],
    [/>/g, "&gt;", "angle brackets"],
    [/_/g, "\\_", "underscores"],
  ];

  return replacements.reduce(function (
    s: string,
    replacement: [RegExp, string, string]
  ) {
    const name = replacement[2];
    return name && skips.indexOf(name) !== -1
      ? s
      : s.replace(replacement[0], replacement[1]);
  }, string);
}


    export function escapeRegExp(str: string) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); // $& means the whole matched string
  }

export function prepareObsidianTag(raw: string): {
  accepted: string | null;
  rejected: string | null;
} {
  const tag = String(raw).replace(/^#/, "").trim();
  if (!tag) {
    return { accepted: null, rejected: null };
  }
  // Keep only tags that Obsidian accepts: letters, numbers, _, -, and /.
  // A tag cannot be only numbers. Anki also rejects tags that contain spaces.
  if (!/^(?=.*[^\p{N}])[\p{L}\p{N}_/-]+$/u.test(tag)) {
    return { accepted: null, rejected: tag };
  }
  return { accepted: tag, rejected: null };
}
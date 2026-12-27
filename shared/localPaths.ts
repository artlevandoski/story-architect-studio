// Local folders in the owner's text stay private: an AI never gets them.

export const PATH_PLACEHOLDER = '[local path removed]';

// Each pattern captures the text to keep before the path in group 1.
const LOCAL_PATH_PATTERNS = [
  /()\bfile:\/\/\S+/gi,
  /()\b[A-Za-z]:[\\/][^\s"'<>|]*/g, // C:\Users\... or C:/Users/...
  /()\\\\[^\s"'<>|]+/g, // \\server\share
  /(^|\s)~\/[^\s"'<>|]*/gm,
  /(^|\s)\/(?:Users|home|Volumes|mnt)\/[^\s"'<>|]*/gm,
];

/** Removes local file paths so device details never leave the device in text for an AI. */
export function redactLocalPaths(text: string): string {
  return LOCAL_PATH_PATTERNS.reduce((out, re) => out.replace(re, `$1${PATH_PLACEHOLDER}`), text);
}

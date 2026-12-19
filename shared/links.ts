// Saved web links. The studio stores and displays them; it never fetches them on
// the server. Access controls stay with the original service.

const PROVIDERS: [string, string][] = [
  ['dropbox.com', 'Dropbox'], ['dropboxusercontent.com', 'Dropbox'], ['db.tt', 'Dropbox'],
  ['suno.com', 'Suno'], ['suno.ai', 'Suno'],
  ['github.com', 'GitHub'], ['github.io', 'GitHub Pages'], ['gist.github.com', 'GitHub'],
  ['1drv.ms', 'OneDrive'], ['onedrive.live.com', 'OneDrive'], ['sharepoint.com', 'Microsoft 365'],
  ['chatgpt.com', 'ChatGPT'], ['chat.openai.com', 'ChatGPT'],
  ['claude.ai', 'Claude'],
  ['docs.google.com', 'Google Docs'], ['drive.google.com', 'Google Drive'],
  ['figma.com', 'Figma'], ['youtube.com', 'YouTube'], ['youtu.be', 'YouTube'],
];

/** Providers whose links are saved AI conversations, gathered by the AI Workspace. */
export const CONVERSATION_PROVIDERS = new Set(['ChatGPT', 'Claude']);

export const MAX_URL_LENGTH = 2048;

export function providerFor(host: string): string {
  const h = host.toLowerCase();
  // Longest suffix wins so gist.github.com beats github.com.
  let best: [string, string] | undefined;
  for (const p of PROVIDERS) {
    if ((h === p[0] || h.endsWith('.' + p[0])) && (!best || p[0].length > best[0].length)) best = p;
  }
  return best?.[1] ?? 'Website';
}

export type LinkCheck = { ok: true; url: string; host: string; provider: string } | { ok: false; reason: string };

/**
 * Accepts only http(s) links without embedded credentials. The query string and
 * fragment are preserved exactly (they often carry share tokens).
 */
export function checkLink(input: unknown): LinkCheck {
  if (typeof input !== 'string' || !input.trim()) return { ok: false, reason: 'Enter a web address.' };
  const raw = input.trim();
  if (raw.length > MAX_URL_LENGTH) return { ok: false, reason: 'That web address is too long.' };
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, reason: 'Enter a full web address starting with https://' };
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, reason: 'Only http and https links can be saved.' };
  if (u.username || u.password) return { ok: false, reason: 'Remove the user name or password from the link.' };
  if (!u.hostname) return { ok: false, reason: 'Enter a full web address.' };
  return { ok: true, url: u.href, host: u.hostname, provider: providerFor(u.hostname) };
}

export type ProjectLinkKind = 'github' | 'website';
export const MAX_DESCRIPTION_LENGTH = 1000;

/**
 * The project banner's GitHub and website buttons. GitHub must be a github.com
 * address; the website may be any http(s) page.
 */
export function checkProjectLink(kind: ProjectLinkKind, input: unknown): LinkCheck {
  const c = checkLink(input);
  if (!c.ok) return c;
  if (kind === 'github') {
    const h = c.host.toLowerCase();
    if (h !== 'github.com' && h !== 'www.github.com') return { ok: false, reason: 'Enter a github.com address, for example https://github.com/you/project' };
  }
  return c;
}

/** True when text is nothing but a single web link (used by quick capture). */
export function looksLikeLink(text: string): boolean {
  const t = text.trim();
  return /^https?:\/\/\S+$/i.test(t) && checkLink(t).ok;
}

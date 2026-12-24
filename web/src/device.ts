/**
 * How much this browser may keep. Chosen per device and never synced.
 *
 * - personal: your own phone or computer. Unsent drafts and queued changes are
 *   kept on the device, and the studio keeps a copy of what it last showed so it
 *   opens offline.
 * - restricted: a work or shared computer. Nothing is kept after the tab
 *   closes; the studio warns before you leave with unsent work.
 *
 * New browsers start restricted until the person says otherwise.
 */
export type DeviceProfile = 'personal' | 'restricted';

const PROFILE_KEY = 'sas.deviceProfile';
const DRAFT_KEY = 'sas.captureDraft';
/** Keys that hold studio content and are removed when content may no longer stay. */
const CONTENT_KEYS = [DRAFT_KEY, 'sas.notifiedReminders'];

export function deviceProfile(): DeviceProfile {
  return localStorage.getItem(PROFILE_KEY) === 'personal' ? 'personal' : 'restricted';
}

/** True once the person has picked a profile on this browser. */
export function profileChosen(): boolean {
  return localStorage.getItem(PROFILE_KEY) !== null;
}

/** Saves the choice and reloads, so storage starts clean in the new mode. */
export function chooseProfile(p: DeviceProfile) {
  localStorage.setItem(PROFILE_KEY, p);
  if (p === 'restricted') for (const k of CONTENT_KEYS) localStorage.removeItem(k);
}

export function clearContentKeys() {
  for (const k of CONTENT_KEYS) localStorage.removeItem(k);
}

/** Capture drafts survive a closed tab only on personal devices. */
export const captureDraft = {
  load: () => (deviceProfile() === 'personal' ? localStorage.getItem(DRAFT_KEY) ?? '' : ''),
  save: (text: string) => {
    if (deviceProfile() !== 'personal') return;
    if (text) localStorage.setItem(DRAFT_KEY, text);
    else localStorage.removeItem(DRAFT_KEY);
  },
};

// ---------- leaving with unsent work (restricted devices) ----------

const unsaved = new Set<string>();
let pendingSends = 0;

export function markUnsaved(id: string, dirty: boolean) {
  if (dirty) unsaved.add(id);
  else unsaved.delete(id);
}

export function setPendingSends(n: number) {
  pendingSends = n;
}

/** Nothing typed or queued may silently vanish on a restricted device. */
export function installLeaveGuard() {
  addEventListener('beforeunload', (e) => {
    if (deviceProfile() === 'personal') return; // drafts and the outbox are kept
    if (unsaved.size === 0 && pendingSends === 0) return;
    e.preventDefault();
    e.returnValue = '';
  });
}

/**
 * Copies text. The clipboard API needs https or localhost, so a studio opened
 * over plain http on the home network uses the older way. False when neither works.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch { /* fall through to the older way */ }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('aria-hidden', 'true');
  area.style.cssText = 'position:fixed;opacity:0';
  // Inside an open dialog, anything outside it cannot take focus.
  const back = document.activeElement as HTMLElement | null;
  (document.querySelector('dialog[open]') ?? document.body).append(area);
  area.select();
  const ok = document.execCommand('copy');
  area.remove();
  back?.focus();
  return ok;
}

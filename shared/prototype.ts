import { sha256Hex } from './sha256';
import { PROJECT_COLORS, type ProjectType } from './types';
import { checkLink } from './links';

// Prototype import. The prototype kept everything in one IndexedDB record
// ("architectV1" / "studio" / key 1) on its own origin. tools/prototype-export.html
// downloads that record as JSON on the prototype's origin; the studio reads the
// file here, shows a preview and imports only after confirmation.
//
// IDs are derived from content, so importing the same export twice produces the
// same IDs and the second import reports duplicates instead of copying again.

export const PROTOTYPE_FORMAT = 'story-architect-prototype-export';

export interface PrototypeData {
  inbox: string[];
  projects: { name: string; type?: string; cover?: unknown; items: PrototypeItem[] }[];
}
interface PrototypeItem { kind?: string; title?: string; body?: string; img?: unknown; pin?: boolean; done?: boolean; url?: string }

export interface ImportProject { id: string; name: string; type: ProjectType; color: string; coverItemId: string | null }
export interface ImportItem {
  id: string; projectId: string | null; kind: 'idea' | 'note' | 'task' | 'link' | 'artwork';
  title: string; body: string; pinned: boolean; done: boolean;
  url?: string;
  /** Artwork uploaded by the user in the prototype, as a data: URL. Converted to an asset on import. */
  image?: string;
}
export interface ImportPlan {
  projects: ImportProject[];
  items: ImportItem[];
  /** Prototype sample artwork (sprite references) is never imported as production art. */
  skippedSampleArt: number;
  skippedInvalid: number;
}

const TYPE_MAP: Record<string, ProjectType> = {
  'video game': 'Video game', 'board game': 'Tabletop', tabletop: 'Tabletop', novel: 'Novel', music: 'Music',
  animation: 'Animation', maker: 'Maker', software: 'Software', professional: 'Professional', general: 'General',
};
const KIND_MAP: Record<string, ImportItem['kind']> = {
  Ideas: 'idea', Notes: 'note', Tasks: 'task', Links: 'link', Artwork: 'artwork',
};

export type ParseResult = { ok: true; data: PrototypeData } | { ok: false; reason: string };

/** Accepts the wrapped export file or the raw prototype record. */
export function parsePrototypeExport(json: unknown): ParseResult {
  let data: unknown = json;
  if (json && typeof json === 'object' && (json as { format?: unknown }).format === PROTOTYPE_FORMAT) {
    data = (json as { data?: unknown }).data;
  }
  if (!data || typeof data !== 'object') return { ok: false, reason: 'This file is not a prototype export.' };
  const d = data as Partial<PrototypeData>;
  if (!Array.isArray(d.projects) || !Array.isArray(d.inbox ?? [])) return { ok: false, reason: 'This file is not a prototype export.' };
  for (const p of d.projects) {
    if (!p || typeof p !== 'object' || typeof p.name !== 'string' || !Array.isArray(p.items)) {
      return { ok: false, reason: 'A project in this file is incomplete.' };
    }
  }
  return { ok: true, data: { inbox: (d.inbox ?? []).filter((x): x is string => typeof x === 'string'), projects: d.projects } };
}

/** UUID-shaped ID from a SHA-256 of the given text (stable across imports). */
export async function stableId(text: string): Promise<string> {
  const h = await sha256Hex(new TextEncoder().encode(text));
  const variant = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const clip = (s: unknown, max: number) => (typeof s === 'string' ? s.trim().slice(0, max) : '');
const isDataImage = (v: unknown): v is string => typeof v === 'string' && /^data:image\/(png|jpeg|webp|gif);base64,/.test(v);

export async function planPrototypeImport(data: PrototypeData): Promise<ImportPlan> {
  const plan: ImportPlan = { projects: [], items: [], skippedSampleArt: 0, skippedInvalid: 0 };
  const seen = new Map<string, number>();
  // Identical content gets an occurrence number so real duplicates inside one export both survive.
  const idFor = async (key: string) => {
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return stableId(`prototype|${key}|${n}`);
  };

  for (const [pi, p] of data.projects.entries()) {
    const name = clip(p.name, 120);
    if (!name) { plan.skippedInvalid++; continue; }
    const projectId = await idFor(`project|${name}`);
    const project: ImportProject = {
      id: projectId, name,
      type: TYPE_MAP[(p.type ?? '').toLowerCase()] ?? 'General',
      color: PROJECT_COLORS[pi % PROJECT_COLORS.length]!,
      coverItemId: null,
    };
    plan.projects.push(project);
    for (const it of p.items) {
      const kind = KIND_MAP[it?.kind ?? ''];
      const title = clip(it?.title, 500) || (kind === 'artwork' ? 'Artwork' : '');
      if (!kind || !title) { plan.skippedInvalid++; continue; }
      const body = clip(it.body, 20_000);
      if (kind === 'artwork' && !isDataImage(it.img)) { plan.skippedSampleArt++; continue; }
      const item: ImportItem = {
        id: await idFor(`item|${name}|${kind}|${title}|${body}`), projectId, kind, title, body,
        pinned: it.pin === true && kind !== 'task', done: it.done === true,
      };
      if (kind === 'link') {
        const c = checkLink(it.url);
        if (!c.ok) { plan.skippedInvalid++; continue; }
        item.url = c.url;
      }
      if (kind === 'artwork') {
        item.image = it.img as string;
        if (isDataImage(p.cover) && p.cover === it.img && !project.coverItemId) project.coverItemId = item.id;
      } else if (isDataImage(it.img)) {
        // A note or idea with an attached picture: keep the text; the picture becomes its own artwork item.
        plan.items.push(item);
        plan.items.push({ id: await idFor(`item|${name}|artwork|${title}`), projectId, kind: 'artwork', title, body: '', pinned: item.pinned, done: false, image: it.img });
        continue;
      }
      plan.items.push(item);
    }
  }
  for (const text of data.inbox) {
    const title = clip(text, 500);
    if (!title) continue;
    plan.items.push({ id: await idFor(`inbox|${title}`), projectId: null, kind: 'idea', title, body: '', pinned: false, done: false });
  }
  return plan;
}

export function planCounts(plan: ImportPlan) {
  const by = (k: ImportItem['kind']) => plan.items.filter((i) => i.kind === k).length;
  return {
    projects: plan.projects.length,
    inbox: plan.items.filter((i) => i.projectId === null).length,
    ideas: by('idea'), notes: by('note'), tasks: by('task'), links: by('link'), artwork: by('artwork'),
  };
}

/** The data: URL of an imported image as bytes plus type. */
export function decodeDataImage(dataUrl: string): { type: string; bytes: Uint8Array<ArrayBuffer> } {
  const m = /^data:(image\/(?:png|jpeg|webp|gif));base64,(.*)$/s.exec(dataUrl);
  if (!m) throw new Error('Not an image data URL');
  const bin = atob(m[2]!);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { type: m[1]!, bytes };
}

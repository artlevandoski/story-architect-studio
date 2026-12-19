// Project types and their colors. Each type has one color; a project's color
// always follows its type. Custom types are any other name the owner types in.
import { PROJECT_TYPES } from './types';

export const MAX_TYPE_LENGTH = 40;

export const TYPE_COLORS: Record<string, string> = {
  'Video game': '#7BF2BD', Tabletop: '#FFBD42', Novel: '#C59BFF', Music: '#FF8FA3', Animation: '#FF9F68',
  Maker: '#B5E86F', Software: '#8FB8FF', Web: '#6FD3E8', Professional: '#A8B4C8', General: '#F2C9A0',
};

/** Colors for custom types, picked by the type's name so it is always the same. */
const CUSTOM_COLORS = ['#F27BD0', '#7B9BF2', '#5FD39A', '#E0A85F', '#B08FFF', '#4FC3B0', '#E87B7B', '#C2D86F'];

export const isBuiltInType = (type: string) => (PROJECT_TYPES as readonly string[]).includes(type);

export function typeColor(type: string): string {
  const known = TYPE_COLORS[type];
  if (known) return known;
  let h = 0;
  for (const ch of type.toLowerCase()) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return CUSTOM_COLORS[h % CUSTOM_COLORS.length]!;
}

/** Cleans a typed type name: trims, folds spaces, and uses a built-in's spelling when it matches one. */
export function cleanType(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const t = input.trim().replace(/\s+/g, ' ');
  if (!t || t.length > MAX_TYPE_LENGTH) return null;
  return PROJECT_TYPES.find((b) => b.toLowerCase() === t.toLowerCase()) ?? t;
}

/** Custom types already in use, for the Type menu. */
export function customTypes(projects: { type: string }[]): string[] {
  return [...new Set(projects.map((p) => p.type).filter((t) => !isBuiltInType(t)))].sort((a, b) => a.localeCompare(b));
}

import { describe, expect, it } from 'vitest';
import { cleanType, customTypes, typeColor, TYPE_COLORS } from '../../shared/projectTypes';
import { PROJECT_TYPES } from '../../shared/types';

describe('project types', () => {
  it('gives every built-in type, Web included, its own color', () => {
    expect(PROJECT_TYPES).toContain('Web');
    const colors = PROJECT_TYPES.map((t) => typeColor(t));
    expect(colors.every((c) => /^#[0-9A-F]{6}$/i.test(c))).toBe(true);
    expect(new Set(colors).size).toBe(PROJECT_TYPES.length);
    expect(Object.keys(TYPE_COLORS).sort()).toEqual([...PROJECT_TYPES].sort());
  });
  it('gives a custom type the same color every time, whatever its capitals', () => {
    expect(typeColor('Podcast')).toBe(typeColor('podcast'));
    expect(typeColor('Podcast')).toMatch(/^#[0-9A-F]{6}$/i);
  });
  it('cleans typed names and uses a built-in spelling when one matches', () => {
    expect(cleanType('  web ')).toBe('Web');
    expect(cleanType('video   GAME')).toBe('Video game');
    expect(cleanType(' Board  book ')).toBe('Board book');
    expect(cleanType('')).toBeNull();
    expect(cleanType('x'.repeat(41))).toBeNull();
    expect(cleanType(7)).toBeNull();
  });
  it('lists custom types in use once, in order', () => {
    expect(customTypes([{ type: 'Zine' }, { type: 'Novel' }, { type: 'Podcast' }, { type: 'Zine' }])).toEqual(['Podcast', 'Zine']);
  });
});

import { describe, expect, it } from 'vitest';
import { firstLine, joinNextAction, listLines, splitNextAction } from '../../shared/nextAction';

describe('next action', () => {
  it('shows the first line of older text as the action and the rest as steps', () => {
    expect(splitNextAction({ nextAction: 'Ship it\r\n\r\n- Build\r\n2. Test\n* [ ] Tag', nextSteps: null })).toEqual({ action: 'Ship it', steps: ['Build', 'Test', 'Tag'] });
    expect(splitNextAction({ nextAction: 'One line' })).toEqual({ action: 'One line', steps: [] });
    expect(splitNextAction({ nextAction: '  ', nextSteps: null })).toBeNull();
    expect(splitNextAction({ nextAction: null, nextSteps: null })).toBeNull();
  });
  it('uses saved steps as they are', () => {
    expect(splitNextAction({ nextAction: 'Ship it', nextSteps: 'Build\nTest' })).toEqual({ action: 'Ship it', steps: ['Build', 'Test'] });
  });
  it('keeps numbers and dashes that are not list marks', () => {
    expect(listLines('0.1.5 release\n-5 degrees\n2026 plan')).toEqual(['0.1.5 release', '-5 degrees', '2026 plan']);
  });
  it('joins and shortens', () => {
    expect(joinNextAction('A', 'B\nC')).toBe('A\nB\nC');
    expect(joinNextAction('A', null)).toBe('A');
    expect(firstLine('\n  Hello \nmore')).toBe('Hello');
  });
});

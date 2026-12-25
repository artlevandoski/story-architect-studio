import { describe, expect, it } from 'vitest';
import { buildBrief } from '../../shared/aiBrief';
import type { ProjectDetail } from '../../shared/types';

const brief = (body: string) => buildBrief({
  detail: {
    project: { id: 'p', name: 'Harbor', type: 'Novel', description: null, nextAction: null, nextSteps: null, standing: null },
    items: [], pins: [], tasks: [], journal: [], questions: [],
    lastSession: { id: 'j', kind: 'session', body, blockers: null, commit: 'abc1234', aiName: 'Claude Code', authorName: 'Robin', workDate: '2026-12-25', createdAt: '2026-12-25T10:00:00.000Z' },
  } as unknown as ProjectDetail,
  since: null, today: '2026-12-25', ending: 'paste',
});

describe('the last session in the update for an AI', () => {
  it('keeps a list as a list, one point per line', () => {
    expect(brief('- Wrote chapter one\n- Fixed the map')).toContain('by Claude Code.\n\n- Wrote chapter one\n- Fixed the map\n- Commit: abc1234\n');
  });
  it('keeps a single text as one point', () => {
    expect(brief('Wrote chapter one')).toContain('\n\n- Wrote chapter one\n- Commit: abc1234\n');
    expect(brief('- Wrote chapter one')).not.toContain('- - ');
  });
});

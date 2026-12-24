import { describe, expect, it } from 'vitest';
import { parseAiNote, possibleSecrets } from '../../shared/aiNote';

const FULL = `## Studio summary
Project: Harbor Lights
Studio ID: 692ADC2A-3219-4b9a-a89d-28f47d1fa7e1
Work date: 2026-12-20
AI: Claude Code
Commit: \`3f9c2ab\`
Done this session:
- Added offline maps
- Fixed tide times
Where it stands: Offline maps work on the simulator.
Works: Tide times
Half done:
- Weather warnings
Broken: The map flickers
Next action: Try the map on a phone
Steps:
1. Install the build
2. Turn on airplane mode
Tasks to add:
- [Test] Rotate the phone
  - Portrait and landscape
- [To do] Write the store description
- Pick screenshots
Tasks finished:
- Add offline maps
Questions for Robin:
- Feet or meters?
Decisions by Robin:
- No account needed
Decisions by AI:
- Save maps per harbor
  because downloads stay small
Ideas:
- Harbor photos

## What I did

Ideas: this is ordinary text, not a label.
`;

describe('reading an AI note', () => {
  it('reads a full note', () => {
    expect(parseAiNote(FULL)).toEqual({
      project: 'Harbor Lights', studioId: '692adc2a-3219-4b9a-a89d-28f47d1fa7e1', workDate: '2026-12-20', workDateText: null, aiName: 'Claude Code', commit: '3f9c2ab',
      done: '- Added offline maps\n- Fixed tide times', whereItStands: 'Offline maps work on the simulator.',
      works: 'Tide times', halfDone: '- Weather warnings', broken: 'The map flickers',
      nextAction: 'Try the map on a phone', steps: 'Install the build\nTurn on airplane mode',
      tasks: [
        { text: 'Rotate the phone', more: 'Portrait and landscape', type: 'test' },
        { text: 'Write the store description', more: '', type: 'todo' },
        { text: 'Pick screenshots', more: '', type: 'todo' },
      ],
      finished: ['Add offline maps'],
      questions: [{ text: 'Feet or meters?', more: '' }],
      ownerDecisions: [{ text: 'No account needed', more: '' }],
      aiDecisions: [{ text: 'Save maps per harbor because downloads stay small', more: '' }],
      ideas: [{ text: 'Harbor photos', more: '' }],
      missing: [],
    });
  });

  it('gives the same result with Windows line endings, a fence, bold labels, * lists and other letter case', () => {
    const want = parseAiNote(FULL);
    expect(parseAiNote(FULL.replace(/\n/g, '\r\n'))).toEqual(want);
    const [block, rest] = FULL.split('\n\n## What');
    expect(parseAiNote(`Here is the note:\n\n\`\`\`text\n${block}\n\`\`\`\n\n## What${rest}`)).toEqual(want);
    expect(parseAiNote(`## Studio summary\n\n\`\`\`\n${block!.split('\n').slice(1).join('\n')}\n\`\`\`\nMore`)).toEqual(want);
    expect(parseAiNote(block!.replace(/^([A-Z][A-Za-z ]+):/gm, '**$1:**'))).toEqual(want);
    expect(parseAiNote(block!.replace(/^([A-Z][A-Za-z ]+):/gm, '**$1**:'))).toEqual(want);
    expect(parseAiNote(block!.replace(/^([A-Z][A-Za-z ]+):/gm, (m) => m.toUpperCase()).replace('## Studio summary', '# STUDIO SUMMARY'))).toEqual(want);
    expect(parseAiNote(block!.replace(/^- /gm, '* '))?.tasks).toEqual(want!.tasks);
    expect(parseAiNote(block!.replace(/^([A-Z][A-Za-z ]+):/gm, '- $1:').replace(/^(- \[|- [A-Z](?![^\n]*:)|\d\.|  )/gm, '    $1'))?.questions).toEqual(want!.questions);
  });

  it('treats None and blank as no information', () => {
    const n = parseAiNote(`## Studio summary
Project: Harbor Lights
Studio ID: None
Work date: YYYY-MM-DD
AI:
Commit: n/a
Done this session: None.
Where it stands: (one sentence)
Works: none
Half done:
Broken:
- None
Next action: None
Steps:
Tasks to add:
- None
Tasks finished: None yet
Questions for Robin: None
Decisions by Robin: -
Decisions by AI: None
Ideas: None`)!;
    expect(n).toMatchObject({ project: 'Harbor Lights', studioId: null, workDate: null, workDateText: null, aiName: null, commit: null, done: null,
      whereItStands: null, works: null, halfDone: null, broken: null, nextAction: null, steps: null, tasks: [], finished: [], questions: [],
      ownerDecisions: [], aiDecisions: [], ideas: [], missing: [] });
  });

  it('says which labels are missing and keeps going', () => {
    const n = parseAiNote('## Studio summary\nNext action: Ship it\nWork date: next Tuesday')!;
    expect(n).toMatchObject({ nextAction: 'Ship it', workDate: null, workDateText: 'next Tuesday', project: null });
    expect(n.missing).toContain('Works');
    expect(n.missing).not.toContain('Next action');
  });

  it('does not take a list line or unknown words with a colon for a label', () => {
    const n = parseAiNote('## Studio summary\nWorks:\n- Broken: links are now found\n- Search\nDone this session:\nFixed: the map\nIdeas:\n- One\n\nThat is all: goodbye.')!;
    expect(n.works).toBe('- Broken: links are now found\n- Search');
    expect(n.broken).toBeNull();
    expect(n.done).toBe('Fixed: the map');
    expect(n.ideas).toEqual([{ text: 'One', more: '' }]);
  });

  it('keeps commands written in a code block inside a value', () => {
    expect(parseAiNote('## Studio summary\nNext action: Run it\nSteps:\n- Build\n```\nnpm test\n```\nIdeas: One')).toMatchObject({ steps: expect.stringContaining('npm test'), ideas: [{ text: 'One' }] });
  });

  it('never guesses when there is no summary block', () => {
    expect(parseAiNote('Project: X\nNext action: Y')).toBeNull();
    expect(parseAiNote('I wrote a studio summary for you.')).toBeNull();
    expect(parseAiNote('## Studio summary\n\nJust prose.')).toBeNull();
    expect(parseAiNote('')).toBeNull();
  });
});

describe('possible passwords and keys', () => {
  // Built from parts so nothing here looks like a real key to a scanner.
  it('finds likely ones and never shows them whole', () => {
    const text = ['fine', 'password: hunter2hunter2', `key ${'gh' + 'p_'}${'a1B2'.repeat(9)}`, '-----BEGIN ' + 'PRIVATE KEY-----', 'postgres://me:s3cret@db/x', `API_KEY=${'q9'.repeat(8)}`].join('\n');
    const found = possibleSecrets(text);
    expect(found.map((f) => f.line)).toEqual([2, 3, 4, 5, 6]);
    expect(JSON.stringify(found)).not.toMatch(/hunter2h|s3cret/);
  });
  it('leaves ordinary sentences alone', () => {
    for (const t of ['Password: none', 'The password is required.', 'password: <your password>', 'Reset the password form', 'Commit: 3f9c2ab', 'API key: stored outside Git', 'token = process.env.TOKEN',
      'Studio ID: 692adc2a-3219-4b9a-a89d-28f47d1fa7e1']) expect(possibleSecrets(t), t).toEqual([]);
  });
});

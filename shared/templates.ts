import type { ProjectType } from './types';

// Project templates. A template's defaults are copied into a new project once,
// when it is created. The project records which template and version it came
// from; later edits to these definitions never touch existing projects.

export const TEMPLATE_VERSION = 1;

export interface ProjectTemplate {
  key: string;
  label: string;
  type: ProjectType;
  description: string;
  nextAction: string;
  /** Notes are copied as editable Markdown notes; the first is pinned to the board. */
  notes: { title: string; body: string }[];
  /** Undated starter tasks. */
  tasks: string[];
}

const brief = (focus: string) =>
  `## Premise\n\n_One or two sentences._\n\n## ${focus}\n\n- \n\n## Open questions\n\n- `;

export const TEMPLATES: ProjectTemplate[] = [
  {
    key: 'video-game', label: 'Video game', type: 'Video game',
    description: 'Core loop, levels and a playable prototype.',
    nextAction: 'Write the one-sentence core loop',
    notes: [
      { title: 'Game brief', body: brief('Core loop') },
      { title: 'Level and mission list', body: '| # | Name | Goal | Status |\n|---|---|---|---|\n| 1 |  |  |  |' },
    ],
    tasks: ['Define the core loop', 'Build a greybox prototype', 'Playtest with one person'],
  },
  {
    key: 'tabletop', label: 'Tabletop', type: 'Tabletop',
    description: 'Rules, components and print-and-play testing.',
    nextAction: 'Draft the turn structure',
    notes: [
      { title: 'Game brief', body: brief('Turn structure') },
      { title: 'Component list', body: '- Board\n- Cards\n- Tokens' },
    ],
    tasks: ['Write the first rules draft', 'Make a print-and-play prototype', 'Run a solo playtest'],
  },
  {
    key: 'novel', label: 'Novel', type: 'Novel',
    description: 'Premise, characters and a chapter outline.',
    nextAction: 'Write the premise in two sentences',
    notes: [
      { title: 'Story brief', body: brief('Characters') },
      { title: 'Chapter outline', body: '1. \n2. \n3. ' },
    ],
    tasks: ['Outline act one', 'Write character sketches', 'Draft chapter one'],
  },
  {
    key: 'music', label: 'Music', type: 'Music',
    description: 'Tracks, lyrics and mix notes.',
    nextAction: 'List the tracks in progress',
    notes: [
      { title: 'Release brief', body: brief('Tracks') },
      { title: 'Mix notes', body: '- ' },
    ],
    tasks: ['Choose the track list', 'Record demos', 'Plan the mix'],
  },
  {
    key: 'animation', label: 'Animation', type: 'Animation',
    description: 'Script, storyboard and shot list.',
    nextAction: 'Finish the script beat sheet',
    notes: [
      { title: 'Film brief', body: brief('Beats') },
      { title: 'Shot list', body: '| Shot | Description | Length | Status |\n|---|---|---|---|\n| 1 |  |  |  |' },
    ],
    tasks: ['Write the script', 'Storyboard key scenes', 'Make an animatic'],
  },
  {
    key: 'maker', label: 'Maker', type: 'Maker',
    description: 'Materials, build steps and test fits.',
    nextAction: 'Sketch the design',
    notes: [
      { title: 'Build brief', body: brief('Materials') },
      { title: 'Build log', body: '- ' },
    ],
    tasks: ['Gather materials', 'Build the first version', 'Test and adjust'],
  },
  {
    key: 'software', label: 'Software', type: 'Software',
    description: 'Goals, architecture notes and a first release.',
    nextAction: 'Write the problem statement',
    notes: [
      { title: 'Product brief', body: brief('Requirements') },
      { title: 'Architecture notes', body: '## Components\n\n- \n\n## Decisions\n\n- ' },
    ],
    tasks: ['Set up the repository', 'Build the first working slice', 'Write a release checklist'],
  },
  {
    key: 'web', label: 'Web', type: 'Web',
    description: 'Site map, content plan and a launch checklist.',
    nextAction: 'Sketch the site map',
    notes: [
      { title: 'Site brief', body: brief('Pages') },
      { title: 'Launch checklist', body: '## Before launch\n\n- Domain and hosting\n- Page titles and descriptions\n- Works on a phone\n- Links checked\n\n## After launch\n\n- ' },
    ],
    tasks: ['Choose the domain and hosting', 'Build the home page', 'Check the site on a phone'],
  },
  {
    key: 'professional', label: 'Professional', type: 'Professional',
    description: 'Deliverables, contacts and deadlines.',
    nextAction: 'List the deliverables',
    notes: [
      { title: 'Engagement brief', body: brief('Deliverables') },
      { title: 'Contacts and links', body: '- ' },
    ],
    tasks: ['Confirm scope', 'Set the first deadline', 'Send a status update'],
  },
  {
    key: 'general', label: 'General', type: 'General',
    description: 'A brief and a first next step.',
    nextAction: 'Decide the first step',
    notes: [{ title: 'Project brief', body: brief('Goals') }],
    tasks: ['Write down the goal'],
  },
];

export const templateByKey = (key: string) => TEMPLATES.find((t) => t.key === key);

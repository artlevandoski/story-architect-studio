import { readFileSync } from 'node:fs';

// What the self-hosted build contains from other people (the web app and server
// are bundled, so their notices would otherwise be lost). Add new runtime
// dependencies here; the build stops when one is missing.
const BUNDLED: Record<string, string> = {
  react: 'https://github.com/facebook/react',
  'react-dom': 'https://github.com/facebook/react',
  scheduler: 'https://github.com/facebook/react',
  'ical.js': 'https://github.com/kewisch/ical.js',
};

/** One text file: this project's license, then everyone else's. */
export function licenses(): string {
  const read = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n').trim();
  for (const name of Object.keys(JSON.parse(read('package.json')).dependencies)) {
    if (!BUNDLED[name]) throw new Error(`Add ${name} to scripts/licenses.ts.`);
  }
  const parts = Object.entries(BUNDLED).map(([name, source]) => {
    const { version, license } = JSON.parse(read(`node_modules/${name}/package.json`));
    return `${name} ${version} (${license})\nSource: ${source}\n\n${read(`node_modules/${name}/LICENSE`)}`;
  });
  const line = `\n\n${'='.repeat(78)}\n\n`;
  return [`Story Architect Studio\nCopyright (C) 2026 artlevandoski\n\n${read('TRADEMARKS.md')}`, read('LICENSE'), ...parts].join(line) + '\n';
}

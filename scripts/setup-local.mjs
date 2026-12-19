// Creates .dev.vars from the example if it does not exist, then applies
// migrations to the LOCAL emulated D1 database only (.wrangler/state).
import { copyFileSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';

if (!existsSync('.dev.vars')) {
  copyFileSync('.dev.vars.example', '.dev.vars');
  console.log('Created .dev.vars for the local test identity.');
} else {
  console.log('.dev.vars already exists; left unchanged.');
}
execSync('npx wrangler d1 migrations apply DB --local', { stdio: 'inherit' });

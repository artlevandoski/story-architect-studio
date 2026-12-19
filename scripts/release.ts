import { execSync } from 'node:child_process';

/**
 * Release identifier compiled into the server: the Git commit, with "+changes"
 * when the working tree has uncommitted edits (so a deploy from an unreviewed
 * tree is visible in Settings). Releases are built from a clean commit. A
 * container build has no Git history and passes RELEASE instead.
 */
export function release(): string {
  if (process.env.RELEASE) return process.env.RELEASE;
  try {
    const commit = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
    const dirty = execSync('git status --porcelain', { encoding: 'utf8' }).trim() ? '+changes' : '';
    return commit + dirty;
  } catch {
    return 'unknown';
  }
}

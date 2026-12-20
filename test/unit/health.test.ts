import { describe, expect, it } from 'vitest';
import { attention, environmentOf, footerText } from '../../shared/health';
import type { BackupReport, HealthCheck, HealthReport, SessionInfo } from '../../shared/types';

const NOW = Date.parse('2027-03-10T12:00:00.000Z');
const check = (over: Partial<HealthCheck> = {}): HealthCheck => ({
  ranAt: '2027-03-10T03:17:00.000Z', trigger: 'schedule', ok: true, trashPurged: 0, brokenLinks: 0, stuckUploads: 0,
  errorsLast24h: 0, schema: '0006_health.sql', release: 'abc1234', problems: [], ...over,
});
const report = (over: Partial<HealthReport> = {}): HealthReport => ({
  environment: 'production', release: 'abc1234', lastCheck: check(), recentChecks: [check()], errors: [], ...over,
});

describe('studio health wording', () => {
  it('is quiet when the last check is recent and clean', () => {
    expect(attention(report(), NOW)).toEqual([]);
  });
  it('flags a missing or stale daily check', () => {
    expect(attention(report({ lastCheck: null }), NOW)).toEqual(['The daily check has not run yet.']);
    expect(attention(report({ lastCheck: check({ ranAt: '2027-03-07T03:17:00.000Z' }) }), NOW)[0]).toMatch(/over two days ago/);
  });
  it('passes on the check’s problems and recent errors, but not old ones', () => {
    const r = report({
      lastCheck: check({ ok: false, problems: ['1 broken reference between records.'] }),
      errors: [{ day: '2027-03-10', kind: 'TypeError', count: 2, lastAt: '2027-03-10T09:00:00.000Z' },
        { day: '2027-03-01', kind: 'Error', count: 9, lastAt: '2027-03-01T09:00:00.000Z' }],
    });
    expect(attention(r, NOW)).toEqual(['1 broken reference between records.', '2 unexpected server errors in the last day.']);
  });
});

describe('backup warnings', () => {
  const last = { at: '2027-03-10T03:17:00.000Z', trigger: 'schedule' as const, bytes: 1, artwork: 1, missingArtwork: 0 };
  const said = (over: Partial<BackupReport>) => attention(report({ backup: { state: 'ready', running: false, last, lastError: null, ...over } }), NOW);
  it('is quiet when backups are off or recent', () => {
    expect(said({})).toEqual([]);
    expect(said({ state: 'off', last: null })).toEqual([]);
    expect(said({ last: null })).toEqual([]);
  });
  it('says what is wrong', () => {
    const lastError = { at: '2027-03-10T03:17:00.000Z', message: 'The disk is full.' };
    expect(said({ state: 'missing', lastError })).toEqual(['The backup folder is missing, so backups have stopped.']);
    expect(said({ state: 'unmarked' })[0]).toMatch(/not the one used before/);
    expect(said({ lastError })).toEqual(['The last backup failed: The disk is full.']);
    expect(said({ last: { ...last, at: '2027-03-07T03:17:00.000Z' } })[0]).toMatch(/over two days ago/);
    expect(said({ last: { ...last, missingArtwork: 2 } })[0]).toMatch(/^2 artwork files are missing/);
  });
});

describe('environment labels', () => {
  const base: Omit<SessionInfo, 'identity'> = { user: { id: 'u', displayName: 'A', email: null }, workspaces: [], signOutUrl: null };
  it('uses the environment the server reports', () => {
    expect(footerText({ ...base, identity: 'access', environment: 'production' } as SessionInfo)).toBeNull();
    expect(footerText({ ...base, identity: 'access', environment: 'staging' } as SessionInfo)).toMatch(/staging/);
    expect(footerText({ ...base, identity: 'local-test', environment: 'local' } as SessionInfo)).toMatch(/Local/);
  });
  it('treats a saved session from before environments as staging or local, never production', () => {
    expect(environmentOf({ ...base, identity: 'access' } as SessionInfo)).toBe('staging');
    expect(environmentOf({ ...base, identity: 'local-test' } as SessionInfo)).toBe('local');
  });
});

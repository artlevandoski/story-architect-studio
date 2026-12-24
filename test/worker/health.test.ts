import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { client, uid } from './helpers';
import { recordError } from '../../worker/src/monitor';
import worker from '../../worker/src/index';
import type { HealthReport } from '../../shared/types';

describe('studio health', () => {
  it('tells the app which environment and release it is', async () => {
    const a = await client('tester-a');
    const res = await (exports as any).default.fetch(new Request('http://localhost/api/session', { headers: { 'x-test-user': 'tester-a' } }));
    const body = await res.json();
    expect(body.environment).toBe('local');
    expect(typeof body.release).toBe('string');
    expect(a.ws).toBeTruthy();
  });

  it('removes expired trash, reports problems and keeps a history', async () => {
    const a = await client('tester-a');
    const idea = (await a.send('POST', '/items', { id: uid(), kind: 'idea', title: 'Old trash' })).body;
    await a.send('POST', `/items/${idea.id}/trash`, {});
    await env.DB.prepare("UPDATE trash SET purge_after = '2000-01-01T00:00:00.000Z' WHERE workspace_id = ? AND entity_id = ?").bind(a.ws, idea.id).run();

    const first = (await a.send('POST', '/health/check', {})).body as HealthReport;
    expect(first.lastCheck).toMatchObject({ trigger: 'manual', ok: true, brokenLinks: 0, stuckUploads: 0, schema: '0013_question_trash.sql' });
    expect(first.lastCheck!.trashPurged).toBeGreaterThanOrEqual(1);
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM items WHERE workspace_id = ? AND id = ?').bind(a.ws, idea.id).first<{ n: number }>())!.n).toBe(0);

    // An upload that started two days ago and never finished is a problem.
    const art = (await a.send('POST', '/items', { id: uid(), kind: 'note', title: 'Host' })).body;
    const assetId = uid();
    await env.DB.prepare(`INSERT INTO assets (workspace_id, id, item_id, version, content_type, bytes, digest, original_key,
        thumb_type, thumb_bytes, thumb_digest, thumb_key, author_id, created_at, updated_at)
      SELECT ?, ?, ?, 1, 'image/png', 10, ?, 'k1', 'image/png', 5, ?, 'k2', user_id, '2000-01-01T00:00:00.000Z', '2000-01-01T00:00:00.000Z'
      FROM memberships WHERE workspace_id = ? LIMIT 1`).bind(a.ws, assetId, art.id, 'a'.repeat(64), 'b'.repeat(64), a.ws).run();
    const second = (await a.send('POST', '/health/check', {})).body as HealthReport;
    expect(second.lastCheck!.ok).toBe(false);
    expect(second.lastCheck!.stuckUploads).toBe(1);
    expect(second.lastCheck!.problems.join(' ')).toMatch(/never finished/);
    expect(second.recentChecks.length).toBeGreaterThanOrEqual(2);
    await env.DB.prepare('DELETE FROM assets WHERE workspace_id = ? AND id = ?').bind(a.ws, assetId).run();
  });

  it('counts unexpected errors without storing anything about the request', async () => {
    const a = await client('tester-b');
    await recordError(env as never, 'TypeError');
    await recordError(env as never, 'TypeError');
    const r = (await a.get('/health')).body as HealthReport;
    const today = new Date().toISOString().slice(0, 10);
    expect(r.errors.find((e) => e.day === today && e.kind === 'TypeError')!.count).toBeGreaterThanOrEqual(2);
  });

  it('runs from the daily schedule', async () => {
    const before = await env.DB.prepare("SELECT COUNT(*) AS n FROM health_checks WHERE trigger = 'schedule'").first<{ n: number }>();
    const waits: Promise<unknown>[] = [];
    await worker.scheduled!({ cron: '17 3 * * *', scheduledTime: Date.now(), noRetry() {} } as never, env as never, { waitUntil: (p: Promise<unknown>) => { waits.push(p); }, passThroughOnException() {} } as never);
    await Promise.all(waits);
    const after = await env.DB.prepare("SELECT COUNT(*) AS n FROM health_checks WHERE trigger = 'schedule'").first<{ n: number }>();
    expect(after!.n).toBe(before!.n + 1);
  });
});

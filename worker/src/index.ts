import { handleApi } from './api';
// Route modules register themselves with the API router.
import './studio';
import './questions';
import './notes';
import './aiSessions';
import './aiProposals';
import './media';
import './importer';
import './calendar';
import './sync';
import './trash';
import './export';
import './restore';
import './health';
import { runHealthCheck } from './health';
import type { Env } from './identity';

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return handleApi(request, env);
    // Static assets (the React app) are served by the assets binding before the
    // Worker runs; anything that reaches here is unknown.
    return new Response('Not found', { status: 404 });
  },
  /** Daily Cron Trigger (wrangler.jsonc): removes expired trash and records a health check. */
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runHealthCheck(env, 'schedule'));
  },
} satisfies ExportedHandler<Env>;

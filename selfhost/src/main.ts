// Entry point. "node server.js" runs the studio; "node server.js reset-password"
// lets the person who runs the server choose a new password.
import { chownSync, existsSync, lstatSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OwnerSignIn } from './auth';
import { Studio } from './server';

const here = dirname(fileURLToPath(import.meta.url));
const data = resolve(process.env.DATA_DIR ?? '/data');
const port = Number(process.env.PORT ?? 8080);

/** Started as root (the container's default), take on PUID and PGID before opening any data. */
function dropPrivileges() {
  if (process.platform === 'win32' || process.getuid!() !== 0) return;
  const uid = Number(process.env.PUID ?? 1000), gid = Number(process.env.PGID ?? 1000);
  if (!Number.isInteger(uid) || !Number.isInteger(gid) || uid < 1 || gid < 1) throw new Error('PUID and PGID must be whole numbers above 0.');
  mkdirSync(data, { recursive: true });
  const own = (p: string) => {
    const s = lstatSync(p);
    if (s.isSymbolicLink()) return;
    if (s.uid !== uid || s.gid !== gid) chownSync(p, uid, gid);
    if (s.isDirectory()) for (const f of readdirSync(p)) own(join(p, f));
  };
  own(data);
  process.setgroups!([]);
  process.setgid!(gid);
  process.setuid!(uid);
}

async function main() {
  process.umask(0o077);
  dropPrivileges();
  if (process.argv[2] === 'reset-password') {
    const file = join(data, 'sign-in.sqlite');
    if (!existsSync(file)) throw new Error(`There is no studio in ${data}.`);
    const signIn = new OwnerSignIn(file);
    signIn.reset();
    signIn.close();
    console.log('Every device is signed out. Open the studio within the next hour and choose a new password. Your work is unchanged.');
    return;
  }
  if (process.argv[2]) throw new Error(`Unknown command: ${process.argv[2]}. The only command is reset-password.`);

  const studio = new Studio({ data, client: join(here, 'client'), migrations: join(here, 'migrations') });
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    void studio.close().then(() => process.exit(0));
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  studio.server.on('error', (e) => { console.error(e.message); process.exit(1); });
  studio.server.listen(port, process.env.HOST ?? '0.0.0.0', () => console.log(`Story Architect Studio is running on port ${port}. Data folder: ${data}`));
  await studio.startSchedule();
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });

<p align="center"><img src="brand/logo.png" alt="Story Architect Studio" width="360"></p>

# Story Architect Studio

A private studio for creative projects that you run on your own server: capture ideas from the phone, organise them into
projects with artwork, plan the work with tasks and a calendar, and pick up where you left off from the dashboard.

- **Desktop** opens on the dashboard: today's tasks, the project to resume, and the inbox.
- **Phone** opens on capture: type or photograph an idea in seconds.
- **Projects** are led by their artwork, with notes, resources, decisions, a journal and pinned ideas.
- **Calendar** with recurring events, reminders and calendar file (ICS) import and export.
- **Your data stays yours**: one folder on your server, a 30-day Trash, and export everything to a ZIP.
- AI features are optional. The AI Workspace only prepares text for you to copy; it never calls a model.

## Install it

Read [SELF_HOSTING.md](SELF_HOSTING.md) for Unraid, Docker Compose, backups, updates and reaching it away from home.

This is an early release for one owner per studio. Keep another copy of anything important.

## Work on it

Needs Node 26.

| Command | What it does |
| --- | --- |
| `npm ci` | Install what the build needs |
| `npm run check` | Type checks, all tests and both builds |
| `npm run build:selfhost` | Build the server and web app into `dist-selfhost` |
| `npm run start:selfhost` | Run that build at http://127.0.0.1:8484 |

| Folder | What it holds |
| --- | --- |
| `web/` | The app: React and TypeScript |
| `worker/` | The API, shared by the self-hosted and Cloudflare editions |
| `selfhost/` | What the self-hosted edition adds: database, files, sign-in and web server |
| `shared/`, `migrations/`, `test/` | Shared code, the database schema and the tests |

Some comments mention design documents that are not part of this repository.

# Self-hosting Story Architect Studio

Run the studio on your own server, with everything it keeps in one folder. No Cloudflare account is needed.

> **Early release.** The image is public at `ghcr.io/artlevandoski/story-architect-studio`. Installing, updating and restoring have been tested on one Unraid server. Docker Compose and ARM devices have not been tested yet. Keep another copy of anything important.

## What you need

- A server that runs Docker: Unraid, a NAS, a small PC or a Raspberry Pi (64-bit).
- About 65 MB to download the image (more once unpacked), plus room for your artwork.
- HTTPS, if you want the phone features away from home. See "Reaching it away from home".

## Unraid

1. In the Unraid terminal (**>_**), download the template:

   ```
   wget -O /boot/config/plugins/dockerMan/templates-user/my-StoryArchitectStudio.xml https://raw.githubusercontent.com/artlevandoski/story-architect-studio/main/templates/story-architect-studio.xml
   ```

2. Go to **Docker → Add Container** and choose **StoryArchitectStudio** from the template list.
3. Check the port (8484) and the data folder (`/mnt/user/appdata/story-architect-studio`), then press **Apply**.
4. Open the **WebUI** within an hour and choose your name and password.

## Docker Compose

Set your time zone, `PUID` and `PGID` in `docker-compose.yml`, then:

```
docker compose up -d
```

Open `http://<server>:8484` within an hour and choose your name and password.

### Build it yourself

From the project folder:

```
docker compose up -d --build
```

## Your password

- The studio has one owner and no sign-up. The first password can only be chosen within an hour of a start. If you miss that, restart the container.
- Finish setup before you make the studio reachable from the internet.
- Ten wrong passwords from one address pause sign-in from that address for 15 minutes. Behind a proxy, every visitor shares one address. Devices already signed in carry on.
- A sign-in lasts 30 days and renews while you use it. Change the password under **Settings → Account**, which signs out every other device.
- **Forgotten password:** open the container's console and run the command below, then reload the page within an hour. Your work is kept.

```
node server.js reset-password
```

## The data folder

| Name | What it is |
| --- | --- |
| `studio.sqlite` | Your projects, tasks, calendar, journal and settings |
| `media/` | Your artwork |
| `sign-in.sqlite` | Your password (stored only as a one-way hash) and signed-in devices |
| `copies/` | A copy of the database from each of the last 7 days, and from before each of the last 5 updates |

Files ending in `-wal` and `-shm` belong to the databases. Never delete them while the studio is running.

**Back up the whole folder to another disk or computer.** Anyone with a copy can read your work, because it is not encrypted. The cleanest backup is made with the container stopped. If it was running, restore the newest file in `copies/` instead of `studio.sqlite`.

### Restore

1. Stop the container.
2. Put your backup in place of the data folder.
3. To use a database from `copies/`, first delete `studio.sqlite`, `studio.sqlite-wal` and `studio.sqlite-shm`. Then copy the one you want to `studio.sqlite`.
4. Start the container, sign in and check **Settings → Studio health**.

## Updates

Pull the new image and recreate the container. On Unraid, use **Docker → Check for Updates**. The studio copies its database, then brings it up to date. If that fails, the update is undone and the container's log says why.

To go back to an older version after a database update, restore the matching `before-…` copy as well. An older version refuses to open newer data, so it cannot damage it.

## Reaching it away from home

Plain HTTP is for your home network only. Installing the studio on a phone, opening it offline and device notifications all need HTTPS. Use one of these:

- **Tailscale**: private to your own devices. `tailscale serve` adds HTTPS.
- **A reverse proxy you already run** (Nginx Proxy Manager, SWAG, Caddy, Traefik): send your address to port 8484, pass on the original `Host` header, and allow uploads of at least 25 MB.
- **A Cloudflare Tunnel**: point it at `http://<server>:8484`.

Turn on **Force SSL** or the equivalent, so nobody signs in over plain HTTP from outside.

## Moving from another studio

In the old studio, use **Settings → Your data → Export everything** and include private links. In the new one, choose that file under **Import an export**. You see what it holds before anything is added. This works between the Cloudflare and self-hosted editions in either direction. The old studio is not changed. The trash, revision history and profile picture do not move. Journal entries show your name in the new studio.

Move with version 0.1.2 or later: 0.1.1 shows the newest version of an artwork even when you had gone back to an earlier one.

## For developers

Needs Node 26. Run `npm ci` first.

| Command | What it does |
| --- | --- |
| `npm run build:selfhost` | Builds the server and web app into `dist-selfhost` |
| `npm run start:selfhost` | Runs that build on this computer at http://127.0.0.1:8484, with data in `.selfhost-data` |
| `sh selfhost/check-image.sh <image>` | Starts a built image and checks it in a real container |

- `selfhost/src` holds only what replaces Cloudflare: the database, files, sign-in, request limit, daily job and web server. The API in `worker/src` and the web app are shared by both editions.
- `npm run check` runs the same server tests on both editions.

# Self-hosting Story Architect Studio

Run the studio on your own server, with everything it keeps in one folder. No Cloudflare account is needed.

This guide is about running it. For everyday use, see [USER_GUIDE.md](USER_GUIDE.md).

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
| `backups.json` | Where automatic backups go and how the last one went |
| `before-restore-…/` | What a restore replaced. Delete it once you are happy with the restored studio |

Files ending in `-wal` and `-shm` belong to the databases. Never delete them while the studio is running.

## Automatic backups

From version 0.1.3 the studio can back itself up every night to a second folder. Choose one on **another disk, or better, another computer** (a network share). A backup on the same disk is lost with it.

**Unraid**

1. Create a folder for the backups, for example on a share that is not on the same disk as appdata.
2. Go to **Docker**, click the studio's icon and choose **Edit**.
3. If **Backup folder (optional)** is listed, choose your folder there. If not, choose **Add another Path, Port, Variable, Label or Device**, then **Path**, and enter `/backup` as the container path and your folder as the host path.
4. For a disk or share mounted by Unassigned Devices, set the access mode to **Read/Write - Slave**.
5. Press **Apply**, then open **Settings → Backups** in the studio and press **Back up now**.

**Docker Compose:** create the folder, remove the `#` before the `/backup` line in `docker-compose.yml`, set your path, and run `docker compose up -d`.

The folder must be writable by the studio's user (`PUID` and `PGID`).

- **What is saved:** both databases and all artwork, checked after writing. Artwork is stored once and shared by the backups that need it, so never delete or move single files in there.
- **When:** every night after the 03:17 check, or at the next start if the server was off.
- **How long:** automatic backups rotate. The studio keeps those from the last day, the newest of each of the last 7 days, and the newest of each of the 4 weeks before this one. Old ones are removed only after a new one has passed its checks.
- **Manual backups:** **Back up now** makes one at any time. It stays until you delete it.
- **Download or delete:** choose a backup in **Settings → Backups** to download it as a ZIP, or press **Delete**. Deleting also removes artwork that no other backup needs.
- **Once a week** all stored artwork is read again, and damaged files are replaced from the studio.
- **Warnings** appear in Studio health and on the dashboard when a backup fails, the folder is missing, or none has worked for two days.
- **A missing disk:** the studio marks its folder. If the mark is gone it writes nothing, so a disconnected disk cannot fill the wrong place. Reconnect it and restart the container. If you moved to a new folder on purpose, press **Use this folder and back up**.

**Backups are not encrypted.** Anyone who can open the folder or a downloaded ZIP can read your work. They also hold your password as a one-way hash. Use a private folder, or an encrypted disk.

## Restore a backup

This also works on a fresh install: start a new studio with the same `/backup` folder. You do not need to set it up first.

To restore a downloaded ZIP, unpack it into the backup folder first. Keep the folder `story-architect-studio-…` inside the ZIP as it is.

1. Open the container's console and list the backups:

   ```
   node server.js restore
   ```

2. Choose one by its name, or use `latest`:

   ```
   node server.js restore latest
   ```

   The backup is checked and copied into the data folder, which needs enough room for it. Nothing has changed yet, and `node server.js restore cancel` drops it.

3. Restart the container.
4. Sign in with the password from the time of the backup, and check **Settings → Studio health**. Every device has to sign in again.

What was there before is kept in `before-restore-…` in the data folder, including anything saved between steps 2 and 3. Devices with changes waiting offline send them after they sign in again.

A studio restored onto a fresh install makes its own new folder beside the old one. The old one is never removed for you.

## Without a backup folder

Copy the whole data folder to another disk or computer yourself. The cleanest copy is made with the container stopped. If it was running, use the newest file in `copies/` instead of `studio.sqlite`. To restore it:

1. Stop the container.
2. Put your copy in place of the data folder.
3. To use a database from `copies/`, first delete `studio.sqlite`, `studio.sqlite-wal` and `studio.sqlite-shm`. Then copy the one you want to `studio.sqlite`.
4. Start the container, sign in and check **Settings → Studio health**.

## Updates

Pull the new image and recreate the container. On Unraid, use **Docker → Check for Updates**. The studio copies its database, then brings it up to date. If that fails, the update is undone and the container's log says why.

To go back to an older version after a database update, restore the matching `before-…` copy as well. An older version refuses to open newer data, so it cannot damage it.

## Add a note from an AI

This works with a note from any AI, and the studio never contacts one. The note needs a "Studio summary" block; without it, you can keep the text as a plain journal entry.

1. Open the project, press **Log work** and choose **Paste an AI note**.
2. Paste the note, or choose or drop a .md or .txt file. Press **Review note**.
3. Check the changes. Untick or edit anything you do not want, then press **Add to** your project.
4. If something looks wrong, press **Undo** before you close the window.

## Connect Claude Code

A connected AI reads a project's current state when you start a session with it, including what you decided and answered since the last one, and sends its note back for you to review. This is off until you turn it on.

1. Open **Settings → AI connections** and tick **Allow AI connections**.
2. Press **Connect an AI**, choose what it can read, and press **Create the connection**.
3. Run the command it shows, once, in a terminal on the computer where you use Claude Code. The key in it opens your projects, so keep it private.
4. In a new Claude Code session, say "Start Studio Session". The first time in a chat, Claude asks for the project's name or ID (you can also say it at once: "Start Studio Session on Harbor Lights"). When you finish, say "End Studio Session". After that, the two short phrases are enough in that chat, as often as you like.
5. The note waits on the Dashboard and in the project. Press **Review**, then add it.

For work that is not in the studio yet, say "Start Studio Project" in its chat. Claude gathers what the chat and its folder already tell, asks you what is missing and sends the project to the Dashboard. Press **Review**, check it, press **Create project**, then add its starting note. Nothing exists before you create it.

A chat that was open before you connected does not know the studio yet: quit Claude Code or the Claude app fully, open it again and go back to that chat. The conversation is kept.

You can work on several projects at once, each in its own Claude Code session. **Disconnect** in Settings stops a connection at once. Backups leave connections out, so after a restore, connect again. What the AI reads goes to the company behind it.

Open the studio over HTTPS, or only on a home network you trust, when you create and use a connection: over plain HTTP the key can be read by others on the same network.

## Connect the Claude app

The Claude app connects from the internet, not from your own computer. Your studio must therefore be reachable from the internet over HTTPS. An address that only works at home or inside Tailscale is enough for Claude Code, but not for the app. A second sign-in page in front of the studio also blocks it.

1. Open the studio at its internet address. Under **Settings → AI connections**, tick **Allow AI connections**. If it says you opened another address, press **Use** with the address you are on.
2. In Claude, open **Customize → Connectors**, then add a custom connector.
3. Name it "Story Architect Studio" and enter your studio's address with `/mcp` at the end, for example `https://studio.example.com/mcp`. If it asks how to sign in, choose automatic registration.
4. Press **Connect**. Your studio opens. Sign in if it asks, check that the approval goes to `claude.ai`, choose what Claude can read and press **Allow**.
5. In a chat, press **+**, then **Connectors**, and switch the studio on. Say "Start Studio Session".

If you use Claude Code with the same Claude account, the connector can appear there too, so you may not need a separate key.

ChatGPT and Gemini have not been tried yet. With those, use **Brief an AI**, then **Log work → Paste an AI note**.

[USER_GUIDE.md](USER_GUIDE.md#working-with-an-ai) explains how to work with a connected AI.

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

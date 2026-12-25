<p align="center"><img src="brand/logo.png" alt="Story Architect Studio" width="360"></p>

# Story Architect Studio

A private home for your creative projects, running on your own server. Capture ideas from your phone, keep each project's
artwork, notes and tasks together, and pick up right where you left off.

![The dashboard: today's tasks beside the project to resume](docs/screenshots/dashboard.jpg)

## What it does

- **Dashboard**: what is due today and this week, and the project to resume.
- **Quick capture**: save an idea, a link or a photo from your phone in seconds.
- **Projects**: games, novels, music, animation, maker projects or your own types, each with artwork, notes, links,
  decisions and a work journal.
- **Where you left off**: your last action and next action wait at the top of every project.
- **Calendar**: events, repeats and reminders, with calendar file (ICS) import and export.
- **Artwork versions**: replace a picture and keep every earlier one.
- **Works with your AI, if you want it**: a connected AI such as Claude reads where a project stands and sends back a note.
  Nothing changes until you review it.
- **Your data stays yours**: one folder on your server, nightly backups to another, a 30-day Trash, and everything exports to a ZIP you can read.

It has one owner, protected by a password. There are no accounts to create elsewhere, no ads and no tracking. The studio
never contacts an AI service by itself, and AI connections are off until you turn them on.

| | |
| --- | --- |
| ![The project gallery](docs/screenshots/projects.jpg) | ![A project with its tasks and where you left off](docs/screenshots/project.jpg) |

## Install on Unraid

1. Open the Unraid terminal (**>_**) and run:

   ```
   wget -O /boot/config/plugins/dockerMan/templates-user/my-StoryArchitectStudio.xml https://raw.githubusercontent.com/artlevandoski/story-architect-studio/main/templates/story-architect-studio.xml
   ```

2. Go to **Docker → Add Container**, choose **StoryArchitectStudio** under **Template**, and click **Apply**.
3. Click the app's icon, choose **WebUI**, and set your name and password **within an hour**.

## Install with Docker

```
docker run -d --name story-architect-studio --restart unless-stopped \
  -p 8484:8080 -v ./studio-data:/data -e TZ=America/New_York \
  ghcr.io/artlevandoski/story-architect-studio:latest
```

Open `http://<your server>:8484` and set your name and password **within an hour**. If you miss that, restart the container.
There is also a [docker-compose.yml](docker-compose.yml).

## Learn to use it

- [USER_GUIDE.md](USER_GUIDE.md): your first project, a normal day, working with an AI, and what to do when something is not right.
- [Project folders](project-folders/README.md): an optional folder template for your files. The studio works fully without it.

## Before you rely on it

- **This is an early release.** It has been installed, updated and restored on one Unraid server. The ARM image and Docker
  Compose have not been tried on a real device yet.
- **Turn on automatic backups**: give the studio a second folder (`/backup`) on another disk or computer. Backups are checked
  and kept for about five weeks. They are not encrypted.
- **Use HTTPS away from home**, for example with Tailscale or a reverse proxy. Installing it on a phone, offline use and
  device notifications need HTTPS too.

[SELF_HOSTING.md](SELF_HOSTING.md) covers all of this, with updates, restoring, moving between studios and a forgotten password.

## Help

Ask a question or report a problem in [Issues](https://github.com/artlevandoski/story-architect-studio/issues). Issues are
public, so leave out your own work, passwords and addresses.

## Change it

The code is TypeScript. [SELF_HOSTING.md](SELF_HOSTING.md#for-developers) ends with the commands for building and testing it.
Some comments mention design documents that are not part of this repository.

## License

Copyright (C) 2026 artlevandoski. Free software under the [GNU Affero General Public License, version 3](LICENSE), with no
warranty. If you share a changed version, or let other people use one over a network, you must offer them its source code
under the same license. The name and logo are not included: see [TRADEMARKS.md](TRADEMARKS.md).

# Project folders (optional)

The studio works fully without this. It is one tidy way to keep a project's **files** beside the studio, so that you and any AI can find them.

- **The studio** knows where a project stands: next action, tasks, questions, decisions and journal.
- **The folder** holds the files: documents, manuscript, recordings and finished work.

Keep each fact in one of the two. If "what comes next" is written in both, one of them will soon be wrong.

Put the folders anywhere: Dropbox, OneDrive, Google Drive, a network share or a plain folder on your computer. The studio never opens them.

## What is in the template

| Name | For |
| --- | --- |
| `README.md` | A few lines about the project, with its ID in the studio |
| `AGENTS.md` | Instructions for every AI that opens the folder |
| `CLAUDE.md` | Points Claude to the same instructions |
| `docs` | The current, approved documents |
| `inbox` | New files and notes, not sorted yet |
| `art`, `audio`, `research`, `manuscript`, `finished` | The files themselves. Delete the ones you do not need. |

## Set it up once

1. On the [project's GitHub page](https://github.com/artlevandoski/story-architect-studio), press **Code → Download ZIP** and unpack it.
2. Make a folder for all your projects, for example `AI Projects`.
3. Copy `_Template` from `project-folders` into it.

## For each project

1. Copy `_Template` and give the copy your project's name.
2. In the studio, open the project, press **Edit project**, then **Copy project ID**. Paste it into `README.md` after "Story Architect Studio ID".
3. Fill in the other lines of `README.md`. Leave out what you do not know yet.
4. If the folder has a web address, save it in the project under **Links**.

If the project is not in the studio yet, start with "Start Studio Project" in a [connected AI](../USER_GUIDE.md#working-with-an-ai), or create it by hand.

## Start a chat

**The AI is connected to the studio and can open the folder:**

```text
Start Studio Session on [project name].
The files are in [where the folder is]. Read AGENTS.md and README.md there first.
Today I want to: [the job]
```

**It is connected, but cannot open the folder:** attach the files it needs and leave out the second line.

**It is not connected:** in the studio, press **Brief an AI**. Paste it into the chat, attach `AGENTS.md` and the files it needs, and add:

```text
Read all of this first. Then tell me in a few sentences where the project stands and what you could not open.
Today I want to: [the job]
```

## End a chat

- **Connected:** say "End Studio Session", then press **Review** in the studio.
- **Not connected:** say "Wrap up". Save the file in `inbox`, then drop it into **Log work → Paste an AI note** in the studio.

Save pictures, recordings and new text in the folder before you leave the chat. A session note is a summary, not a copy of your work.

## File an old chat

For a chat from before you used the studio, paste this at its end:

```text
Wrap up this chat so I can file it. Do not write anything new. Only record what is already here.

First tell me the first thing I asked in this chat. If you cannot see it, stop and say so.

Then give me one Markdown file with:
1. What this project is, in 3 to 5 sentences.
2. Decisions I clearly agreed to.
3. Ideas I never approved, and who suggested each one.
4. The full, final text of anything worth keeping, copied exactly. Use separate files if it is long.
5. Open questions and the next step.
6. Every picture or file in this chat I should download.

Leave out passwords, keys and other people's private details.
At the end, tell me what would be lost if I deleted this chat.
```

If the AI is connected, say "Start Studio Project" after that. It uses the same chat to propose the project.

Check that the first thing you asked is right: in a long chat, an AI may no longer see the beginning. Archive the old chat instead of deleting it.

## Good habits

- Keep one master of each document in `docs`, and move old versions to `docs/archive`.
- Start file names with the date as year-month-day, so they sort in order.
- Keep code in its own folder and in Git, not in a synced folder.
- Never keep passwords, license keys or client records in these folders.

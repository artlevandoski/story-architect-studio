// "Log work": what was done and what comes next, written by hand or pasted from an AI.
import { useState } from 'react';
import { SessionForm } from './forms';
import { AddNote } from './noteForm';
import { AiSessions } from './aiSessions';
import type { AiSession, JournalEntry, Project } from '../../shared/types';

export function LogWork({ project, lastSession, sessions, onReview, onDone }: {
  project: Project; lastSession: JournalEntry | null; sessions: AiSession[]; onReview: (s: AiSession) => void; onDone: () => void;
}) {
  const [paste, setPaste] = useState(false);
  // Once a note is being checked, the choice would only be in the way.
  const [checking, setChecking] = useState(false);
  return (
    <div className="stack">
      <AiSessions sessions={sessions} onReview={onReview} />
      {!checking && (
        <div className="segmented log-choice" role="group" aria-label="How to log it">
          <button type="button" aria-pressed={!paste} onClick={() => setPaste(false)}>Write it myself</button>
          <button type="button" aria-pressed={paste} onClick={() => setPaste(true)}>Paste an AI note</button>
        </div>
      )}
      {/* Both stay, so changing your mind loses nothing you typed. */}
      <div hidden={paste}><SessionForm project={project} lastSession={lastSession} onDone={onDone} /></div>
      <div hidden={!paste}><AddNote project={project} shown={paste} onChecking={setChecking} onDone={onDone} /></div>
    </div>
  );
}

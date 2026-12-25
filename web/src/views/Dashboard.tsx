import { useState } from 'react';
import { useResource, useStudio } from '../data';
import { Link } from '../router';
import { Dialog, Empty, ErrorRetry, Icon, Loading, ProjectArt, TaskRow, formatDate } from '../ui';
import { TaskForm } from '../forms';
import { resumeProject } from '../../../shared/projectOrder';
import { HealthNotice } from '../health';
import { AiSessions, ReviewDialog, useAiSessions } from '../aiSessions';
import { AiProposals } from '../aiProposals';
import { bucketTask } from '../../../shared/dates';
import { workDay } from '../../../shared/journal';
import { splitNextAction } from '../../../shared/nextAction';
import { PROJECT_STATE_LABELS, type AiSession, type Item, type JournalEntry, type Project, type Task } from '../../../shared/types';

export function Dashboard() {
  const { today, session } = useStudio();
  const tasks = useResource<Task[]>('/tasks?status=open');
  const projects = useResource<Project[]>('/projects');
  const inbox = useResource<Item[]>('/inbox');
  const sessions = useResource<JournalEntry[]>('/journal/latest');
  const ai = useAiSessions();
  const [reviewing, setReviewing] = useState<AiSession | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Task | null>(null);
  const projectList = projects.data ?? [];

  const open = tasks.data ?? [];
  const now = open.filter((t) => ['overdue', 'today'].includes(bucketTask(t, today)));
  const soon = open.filter((t) => bucketTask(t, today) === 'upcoming');
  const later = open.filter((t) => ['later', 'undated'].includes(bucketTask(t, today)));

  // Resume the unfinished project worked on most recently (any change to it, its items or journal, or a session start).
  const resume = resumeProject(projectList);
  const resumeTask = resume && open.find((t) => t.projectId === resume.id);
  const resumeSession = resume && sessions.data?.find((j) => j.projectId === resume.id);

  return (
    <div className="page">
      <HealthNotice />
      <AiProposals />
      <AiSessions sessions={ai} onReview={setReviewing} named />
      <div className="dash">
        <section className="card today" aria-labelledby="today-h">
          <div className="row">
            <div>
              <h1 id="today-h">Today</h1>
              <p className="muted">{session.user.displayName} · {formatDate(today, { weekday: 'long', month: 'long', day: 'numeric' })}</p>
            </div>
            <button type="button" className="btn" onClick={() => setAdding(true)}><Icon name="plus" /> Task</button>
          </div>
          {tasks.error ? <ErrorRetry error={tasks.error} onRetry={tasks.reload} what="tasks" /> :
            !tasks.data ? <Loading /> : (
              <>
                <h2 className="group now"><Icon name="play" size={16} /> Now <span className="muted small">overdue and due today</span></h2>
                {now.length ? <ul className="tasks">{now.map((t) => <TaskRow key={t.id} task={t} projects={projectList} onEdit={setEditing} />)}</ul>
                  : <Empty>Nothing due today. Add a dated task or pick something from Later.</Empty>}
                <h2 className="group"><Icon name="calendar" size={16} /> Next 7 days</h2>
                {soon.length ? <ul className="tasks">{soon.map((t) => <TaskRow key={t.id} task={t} projects={projectList} onEdit={setEditing} />)}</ul>
                  : <p className="muted small">Nothing scheduled this week.</p>}
                {later.length > 0 && (
                  <details>
                    <summary>Later and undated ({later.length})</summary>
                    <ul className="tasks">{later.map((t) => <TaskRow key={t.id} task={t} projects={projectList} onEdit={setEditing} />)}</ul>
                  </details>
                )}
              </>
            )}
          <p className="links">
            <Link to="/inbox" className="btn">Idea inbox · {inbox.data?.length ?? '…'}</Link>
            <Link to="/calendar" className="btn">Open calendar</Link>
          </p>
        </section>

        <section className="card resume" aria-labelledby="resume-h">
          <h2 id="resume-h">Resume where you left off</h2>
          {projects.error ? <ErrorRetry error={projects.error} onRetry={projects.reload} what="projects" /> :
            !projects.data ? <Loading /> : resume ? (
              <>
                <ProjectArt project={resume} className="resume-art" />
                <h3>{resume.name}</h3>
                <p className="muted">{PROJECT_STATE_LABELS[resume.state]} · {resume.type}</p>
                <p className="clamp"><strong>Next:</strong> {splitNextAction(resume)?.action || resumeTask?.title || 'Open the project to pick a next action.'}</p>
                {!!resume.openQuestions && (
                  <p><Link to={`/projects/${resume.id}?tab=Questions`}>{resume.openQuestions} open {resume.openQuestions === 1 ? 'question' : 'questions'}</Link></p>
                )}
                {resumeSession && (
                  <p className="muted small">Last session {formatDate(workDay(resumeSession))}{resumeSession.body ? `: ${resumeSession.body.replace(/\s+/g, ' ').slice(0, 140)}` : ''}{resumeSession.blockers ? ` · Blocked by: ${resumeSession.blockers.replace(/\s+/g, ' ').slice(0, 80)}` : ''}</p>
                )}
                <Link to={`/projects/${resume.id}`} className="btn primary wide"><Icon name="play" /> Resume</Link>
              </>
            ) : projectList.length ? (
              <Empty>
                <p>All your projects are completed. Start the next one when you are ready.</p>
                <Link to="/projects?new=1" className="btn primary">New project</Link>
              </Empty>
            ) : (
              <Empty>
                <p>Your studio is empty. Create a project to start.</p>
                <Link to="/projects?new=1" className="btn primary">New project</Link>
              </Empty>
            )}
        </section>
      </div>

      {projectList.length > 0 && (
        <section aria-labelledby="proj-h">
          <div className="row"><h2 id="proj-h">Projects</h2><Link to="/projects" className="btn">All projects</Link></div>
          <ul className="gallery">
            {projectList.slice(0, 6).map((p) => (
              <li key={p.id}>
                <Link to={`/projects/${p.id}`} className="tile">
                  <ProjectArt project={p} />
                  <span className="tile-name">{p.name}</span>
                  <span className="muted small">{p.type} · {PROJECT_STATE_LABELS[p.state]}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <ReviewDialog session={reviewing} projects={projectList} onClose={() => setReviewing(null)} />
      <Dialog open={adding} title="Add task" onClose={() => setAdding(false)}>
        <TaskForm projects={projectList} onDone={() => setAdding(false)} />
      </Dialog>
      <Dialog open={!!editing} title="Edit task" onClose={() => setEditing(null)}>
        {editing && <TaskForm projects={projectList} task={editing} onDone={() => setEditing(null)} />}
      </Dialog>
    </div>
  );
}

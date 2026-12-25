// Shared API contract between web/ and worker/. API version 1.

export const PROJECT_TYPES = [
  'Video game', 'Tabletop', 'Novel', 'Music', 'Animation',
  'Maker', 'Software', 'Web', 'Professional', 'General',
] as const;
export type ProjectType = (typeof PROJECT_TYPES)[number];
// A project's type is one of PROJECT_TYPES or a custom name (see projectTypes.ts).

export const PROJECT_STATES = ['idea', 'planning', 'active', 'waiting', 'on_hold', 'completed'] as const;
export type ProjectState = (typeof PROJECT_STATES)[number];
export const PROJECT_STATE_LABELS: Record<ProjectState, string> = {
  idea: 'Idea', planning: 'Planning', active: 'Active', waiting: 'Waiting', on_hold: 'On hold', completed: 'Completed',
};

/** Project colors; each always appears beside a text label, never alone. */
export const PROJECT_COLORS = ['#7BF2BD', '#FFBD42', '#8FB8FF', '#C59BFF', '#FF8FA3', '#6FD3E8'] as const;

export const PRIORITIES = ['low', 'normal', 'high'] as const;
export type Priority = (typeof PRIORITIES)[number];

export const EVENT_KINDS = ['appointment', 'meeting', 'milestone', 'release', 'work_session', 'reminder'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];
export const EVENT_KIND_LABELS: Record<EventKind, string> = {
  appointment: 'Appointment', meeting: 'Meeting', milestone: 'Milestone',
  release: 'Release', work_session: 'Work session', reminder: 'Reminder',
};

export interface Workspace { id: string; name: string; role: string }
export interface SessionInfo {
  /** avatarVersion changes whenever the profile picture does; null when there is none. */
  user: { id: string; displayName: string; email: string | null; avatarVersion?: string | null };
  workspaces: Workspace[];
  /** How this session was authenticated. Cloudflare builds only accept 'access'; the self-hosted edition, 'owner'. */
  identity: 'local-test' | 'access' | 'owner';
  /** Where to send the browser to sign out, when the provider has one. */
  signOutUrl: string | null;
  /** Which studio this is: the local build, private staging (test data) or production (real work). */
  environment?: StudioEnvironment;
  /** Build identifier (Git commit), shown in Settings and recorded with each release. */
  release?: string;
}

export type StudioEnvironment = 'local' | 'staging' | 'production' | 'self-hosted';

/** One run of the daily health check (counts only). */
export interface HealthCheck {
  ranAt: string;
  trigger: 'schedule' | 'manual';
  ok: boolean;
  trashPurged: number;
  brokenLinks: number;
  stuckUploads: number;
  errorsLast24h: number;
  schema: string;
  release: string;
  problems: string[];
}
export interface HealthReport {
  environment: StudioEnvironment;
  release: string;
  lastCheck: HealthCheck | null;
  recentChecks: HealthCheck[];
  errors: { day: string; kind: string; count: number; lastAt: string }[];
  /** Self-hosted edition only. */
  backup?: BackupReport;
}

/** One finished automatic backup of the self-hosted edition. */
export interface BackupSummary {
  at: string;
  trigger: 'schedule' | 'manual';
  /** Both databases and all the artwork it needs. */
  bytes: number;
  artwork: number;
  /** Artwork files that were missing or damaged in the studio itself. */
  missingArtwork: number;
}
/** One backup in the list in Settings. */
export interface BackupEntry extends BackupSummary {
  /** Its folder's name, made from the time in UTC. */
  name: string;
  projects: number;
  items: number;
  /** Its list of contents cannot be read; it can only be deleted. */
  damaged: boolean;
}
export interface BackupReport {
  /** off: no backup folder was ever set up. unmarked: a folder is there, but not the one used before. */
  state: 'off' | 'ready' | 'missing' | 'unmarked';
  running: boolean;
  last: BackupSummary | null;
  /** Why the latest try failed; null after a success. */
  lastError: { at: string; message: string } | null;
}

/** One entry of the workspace change feed. */
export interface SyncChange { seq: number; entity: string; id: string; op: 'upsert' | 'delete'; at: string }
export interface SyncPage {
  cursor: number;
  changes: SyncChange[];
  more: boolean;
  /** The cursor is missing, expired or from another database: reload everything. */
  reset: boolean;
}

/** Last action holds a whole session summary; next action has room for a few paragraphs. */
export const MAX_LAST_ACTION_LENGTH = 10_000;
export const MAX_NEXT_ACTION_LENGTH = 5000;
/** Each of Works, Half done and Broken. */
export const MAX_STANDING_LENGTH = 5000;
export const MAX_DETAILS_LENGTH = 5000;
/** An AI's whole note. Longer ones are refused, never cut. */
export const MAX_FULL_NOTE_LENGTH = 200_000;
export const MAX_NAME_LENGTH = 80;
export const MAX_COMMIT_LENGTH = 200;

/** Where a project stands, as last reported. The three texts are always replaced together. */
export interface Standing {
  works: string | null; halfDone: string | null; broken: string | null;
  /** The local day of the report, and the person or AI who made it. */
  date: string; by: string | null;
}

export interface Project {
  id: string; name: string; type: string; color: string; state: ProjectState;
  favorite: boolean;
  /** What was done last (the banner's "Where you left off") and what comes next. */
  lastAction: string | null; nextAction: string | null;
  /** One step per line. Null when there are none, or when nextAction is older text that holds them (see nextAction.ts). */
  nextSteps: string | null;
  standing: Standing | null;
  /** How many questions wait for an answer. Read only. */
  openQuestions?: number;
  createdAt: string; updatedAt: string; revision: number;
  /** Artwork item used as the cover, and the asset version it currently shows. */
  coverItemId: string | null; coverAssetId: string | null;
  /** Artwork item shown as the logo beside the name on the project page, and its current version. */
  logoItemId: string | null; logoAssetId: string | null;
  /** Banner details: a short description, the GitHub repository and the finished project's web page. */
  description: string | null; githubUrl: string | null; websiteUrl: string | null;
  templateKey: string | null;
  /** When a timer started on a page from before 0.1.9. Nothing shows it any more. */
  sessionStartedAt: string | null;
  /** Latest work on the project: its own changes, its items, journal entries or a session start. Read only. */
  lastUsedAt?: string;
}

export const ITEM_KINDS = ['idea', 'task', 'note', 'artwork', 'link', 'decision'] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];
export const ITEM_KIND_LABELS: Record<ItemKind, string> = {
  idea: 'Idea', task: 'Task', note: 'Note', artwork: 'Artwork', link: 'Link', decision: 'Decision',
};

/** Artwork is labelled concept or approved; decisions are proposed, approved or superseded. */
export const ARTWORK_LABELS = ['concept', 'approved'] as const;
/** What a picture was uploaded for. Such artwork is managed in Edit project and left out of the Artwork tab. */
export const ART_ROLES = ['logo', 'cover'] as const;
export type ArtRole = (typeof ART_ROLES)[number];
export const ART_ROLE_LABELS: Record<ArtRole, string> = { logo: 'Logo', cover: 'Cover' };
export const DECISION_STATES = ['proposed', 'approved', 'superseded'] as const;
export const APPROVAL_LABELS: Record<string, string> = {
  concept: 'Concept', approved: 'Approved', proposed: 'Proposed', superseded: 'Superseded',
};

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export const THUMB_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
/** Upload limits chosen deliberately (CLOUDFLARE_DEPLOYMENT.md step 1). */
export const MAX_ORIGINAL_BYTES = 20 * 1024 * 1024;
export const MAX_THUMB_BYTES = 1024 * 1024;

export interface LinkInfo { url: string; host: string; provider: string; private: boolean }

export interface AssetInfo {
  id: string; itemId: string; version: number; status: 'pending' | 'ready'; contentType: string;
  bytes: number; width: number | null; height: number | null; createdAt: string;
}

export interface Item {
  id: string; projectId: string | null; kind: ItemKind; title: string; body: string;
  /** concept/approved for artwork; proposed/approved/superseded for decisions. */
  approval: string | null;
  /** Decisions: the person or AI who made it; null when not recorded. */
  decidedBy: string | null;
  /** Artwork uploaded as a logo or cover. Missing from copies an older version saved on a device. */
  artRole?: ArtRole | null;
  tags: string[];
  link: LinkInfo | null;
  /** Artwork: the version currently shown. */
  asset: AssetInfo | null;
  createdAt: string; updatedAt: string; revision: number;
}

export interface JournalEntry {
  id: string; projectId: string; authorId: string; authorName: string; kind: 'session' | 'entry';
  body: string; nextAction: string | null; blockers: string | null; refs: string | null;
  /** Session length in minutes, when the session was timed. */
  durationMin: number | null;
  /** The local day the work was done. Null for entries that count as the day they were saved. */
  workDate: string | null;
  /** The AI that did the session, shown instead of the author, and its commit. */
  aiName: string | null; commit: string | null;
  /** The AI's note is kept word for word; GET /journal/:id/note reads it. */
  hasFullNote: boolean;
  createdAt: string; revision: number;
}

export interface RevisionEntry {
  id: string; entityRevision: number; authorName: string; createdAt: string;
  snapshot: { title: string; body: string; tags: string[]; approval: string | null; decidedBy?: string | null };
}

export interface SearchResult {
  type: 'project' | 'journal' | 'question' | ItemKind; id: string; projectId: string | null; title: string; snippet: string;
  artRole?: ArtRole;
}

export interface Pin { id: string; projectId: string; itemId: string; position: number; item: Item }

export const TASK_TYPES = ['todo', 'test'] as const;
export type TaskType = (typeof TASK_TYPES)[number];
export const TASK_TYPE_LABELS: Record<TaskType, string> = { todo: 'To do', test: 'Test' };

export const QUESTION_STATES = ['open', 'answered', 'dismissed'] as const;
export type QuestionState = (typeof QUESTION_STATES)[number];
export const QUESTION_STATE_LABELS: Record<QuestionState, string> = { open: 'Open', answered: 'Answered', dismissed: 'Dismissed' };
export const MAX_QUESTION_LENGTH = 2000;
export const MAX_ANSWER_LENGTH = 5000;
/** Something only the owner can settle, asked by an AI or by themselves. */
export interface Question {
  id: string; projectId: string; question: string; status: QuestionState; answer: string | null;
  askedBy: string | null; answeredAt: string | null; createdAt: string; updatedAt: string; revision: number;
}

/** Answer to "what would this note meet?", read before a review is shown. */
export interface NoteCheck {
  /** Changes whenever anything in the project does. Sent back when saving. */
  version: string;
  /** The entry this note was already added as, if any. */
  duplicate: NoteDuplicate | null;
}
export interface NoteDuplicate { entryId: string; projectId: string; projectName: string; workDate: string | null; createdAt: string }
/** What saving a note made, and all that Undo needs. */
export interface NoteSaved {
  entryId: string;
  /** The project's revision after its next action, standing or last action changed; null when it was left alone. */
  projectRevision: number | null;
  tasks: string[]; questions: string[]; items: string[]; finished: { id: string; revision: number }[];
  /** Set when the note came from a connected AI: its session, and the project's timer if adding the note stopped it. */
  aiSessionId?: string; timer?: string | null;
}
/** A connected AI at work on a project, or its note waiting for review. */
export interface AiSession {
  id: string; projectId: string; projectName: string; aiName: string;
  status: 'open' | 'waiting' | 'added' | 'discarded'; startedAt: string | null; sentAt: string | null;
}
export interface AiSessionNote extends AiSession { note: string | null }

/** A new project a connected AI proposes. It becomes one only when the owner creates it. */
export interface AiProposal {
  id: string; aiName: string; connectionId: string; name: string; type: string; description: string | null;
  status: 'waiting' | 'accepted' | 'discarded'; projectId: string | null; sentAt: string;
}
export interface AiProposalNote extends AiProposal { note: string | null }

/** Settings, AI connections (self-hosted edition). projects null means all of them, also later ones. */
export interface AiConnection {
  id: string; name: string; kind: 'app' | 'key'; projects: string[] | null; canSend: boolean; createdAt: string; usedAt: string | null;
}
export interface AiAccessReport { enabled: boolean; address: string | null; connections: AiConnection[] }
/** An app asking to connect: the name it gave itself, and where the approval really goes. */
export interface AiConnectRequest { name: string; host: string; known: string | null }

export interface Task {
  id: string; projectId: string | null; title: string; dueDate: string | null; priority: Priority;
  completedAt: string | null; createdAt: string; updatedAt: string; revision: number;
  /** The idea this task was converted from, if any (a backlink, never a copy). */
  sourceItemId: string | null;
  type: TaskType;
  details: string;
  /** RRULE text when the task repeats; `dueDate` is then the first occurrence. */
  recurrence: string | null;
  /** The next occurrence still to do (repeating tasks), otherwise the due date. */
  nextDue: string | null;
  /** In calendar ranges: the occurrence this row stands for (repeating tasks only). */
  occurrenceDate?: string | null;
}

export interface CalendarEvent {
  id: string; projectId: string | null; taskId: string | null; kind: EventKind; title: string; allDay: boolean;
  startAt: string | null; endAt: string | null; startDate: string | null; endDate: string | null;
  zone: string; notes: string; revision: number;
  /** RRULE text for a series; null for a single event or an exception. */
  recurrence: string | null;
  /** Cancelled occurrences of a series (original local dates). */
  exdates: string[];
  /** For an edited occurrence: the series it belongs to and the date it replaces. */
  seriesId: string | null; originalDate: string | null;
  /** Reminder offsets in minutes before the start. */
  reminders: number[];
  /** UID from an imported calendar file, kept so exports preserve it. */
  icsUid: string | null;
}

/** One occurrence in a calendar range: a single event, a series occurrence or an edited occurrence. */
export interface CalendarOccurrence extends CalendarEvent {
  /** Original local date of a series occurrence; null for single events. */
  occurrenceDate: string | null;
  /** Unique within a range: event ID plus occurrence date. */
  key: string;
}

export const REMINDER_OFFSETS = [0, 10, 30, 60, 1440] as const;
export const REMINDER_LABELS: Record<number, string> = {
  0: 'At the start', 10: '10 minutes before', 30: '30 minutes before', 60: '1 hour before', 1440: '1 day before',
};

export interface DueReminder {
  key: string; eventId: string; occurrenceDate: string | null; title: string; projectId: string | null;
  allDay: boolean; startAt: string | null; startDate: string | null; fireAt: string; snoozed: boolean;
}

export interface ProjectDetail {
  project: Project; items: Item[]; pins: Pin[]; tasks: Task[];
  /** The newest entries, by work day. */
  journal: JournalEntry[];
  /** The latest session by work day, however many entries came after it. */
  lastSession: JournalEntry | null;
  /** Open ones first, then the newest. */
  questions: Question[];
}
export interface CalendarRange { from: string; to: string; tasks: Task[]; events: CalendarOccurrence[] }

export interface ApiError { error: { code: string; message: string; current?: unknown } }

/** Something in the trash. It and what belonged to it come back together on restore. */
export interface TrashEntry {
  id: string;
  entity: 'project' | 'item' | 'event' | 'journal' | 'question';
  entityId: string;
  /** Project type, item kind or event kind. */
  kind: string;
  title: string;
  /** For an item or event: the project it belonged to. */
  projectId: string | null;
  projectName: string | null;
  deletedAt: string;
  /** When it is removed for good. */
  purgeAfter: string;
  deletedBy: string;
  /** For a project: how many items went to the trash with it. */
  contents: number;
}

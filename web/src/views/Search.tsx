import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useResource } from '../data';
import { Link, useRoute } from '../router';
import { Empty, ErrorRetry, Icon, Loading } from '../ui';
import { ART_ROLE_LABELS, ITEM_KIND_LABELS, type Project, type SearchResult } from '../../../shared/types';

const TAB_FOR: Record<string, string> = {
  idea: 'Ideas', note: 'Notes', artwork: 'Artwork', link: 'Links', decision: 'Decisions', task: 'Tasks', journal: 'Journal', question: 'Questions',
};
const label = (t: SearchResult['type']) => (t === 'project' ? 'Project' : t === 'journal' ? 'Journal' : t === 'question' ? 'Question' : ITEM_KIND_LABELS[t]);

function target(r: SearchResult): string {
  if (r.type === 'project') return `/projects/${r.id}`;
  if (!r.projectId) return r.type === 'task' ? '/tasks' : '/inbox';
  if (r.artRole) return `/projects/${r.projectId}?edit=images`;
  return `/projects/${r.projectId}?tab=${TAB_FOR[r.type] ?? 'Overview'}`;
}

/** Search box for the top bar. Press "/" anywhere to focus it. */
export function SearchBox() {
  const { navigate, path, search } = useRoute();
  const [q, setQ] = useState(path === '/search' ? search.get('q') ?? '' : '');
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) && !t.isContentEditable && !document.querySelector('dialog[open]')) {
        e.preventDefault();
        ref.current?.focus();
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (q.trim().length >= 2) navigate(`/search?q=${encodeURIComponent(q.trim())}`);
  };
  return (
    <form className="search-box" role="search" onSubmit={submit}>
      <Icon name="search" size={18} />
      <label className="sr-only" htmlFor="top-search">Search the studio</label>
      <input id="top-search" ref={ref} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search  /" maxLength={100} />
    </form>
  );
}

export function SearchView() {
  const { search, navigate } = useRoute();
  const q = search.get('q') ?? '';
  const [text, setText] = useState(q);
  useEffect(() => setText(q), [q]);
  const results = useResource<SearchResult[]>(q.trim().length >= 2 ? `/search?q=${encodeURIComponent(q.trim())}` : null);
  const projects = useResource<Project[]>('/projects');
  const name = (id: string | null) => (id ? projects.data?.find((p) => p.id === id)?.name : null);

  return (
    <div className="page">
      <h1>Search</h1>
      <form className="inline-add" role="search" onSubmit={(e) => { e.preventDefault(); navigate(`/search?q=${encodeURIComponent(text.trim())}`, { replace: true }); }}>
        <label className="sr-only" htmlFor="search-page">Search titles, notes and tags</label>
        <input id="search-page" type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Titles, notes, #tags…" maxLength={100} autoFocus />
        <button className="btn primary">Search</button>
      </form>
      {q.trim().length < 2 ? <p className="muted">Type at least two characters. Search covers project names, titles, notes, tags, questions, journal entries and full notes in your studio only.</p> :
        results.error ? <ErrorRetry error={results.error} onRetry={results.reload} what="results" /> :
          !results.data ? <Loading label="Searching…" /> : results.data.length === 0 ? <Empty>Nothing matches “{q}”.</Empty> : (
            <>
              <p className="muted small" role="status">{results.data.length} {results.data.length === 1 ? 'result' : 'results'}</p>
              <ul className="results">
                {results.data.map((r) => (
                  <li key={r.type + r.id}>
                    <Link to={target(r)} className="result">
                      <span className="tag">{r.artRole ? ART_ROLE_LABELS[r.artRole] : label(r.type)}</span>
                      <span className="result-title">{r.title}</span>
                      {r.snippet && <span className="muted small">{r.snippet}</span>}
                      {r.type !== 'project' && <span className="muted small">{name(r.projectId) ?? (r.type === 'task' ? 'Unassigned' : 'Inbox')}</span>}
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
    </div>
  );
}

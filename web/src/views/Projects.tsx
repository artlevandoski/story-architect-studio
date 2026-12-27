import { useState } from 'react';
import { useResource } from '../data';
import { Link, useRoute } from '../router';
import { splitNextAction } from '../../../shared/nextAction';
import { Dialog, Empty, ErrorRetry, Icon, Loading, ProjectArt } from '../ui';
import { ProjectForm } from '../forms';
import { AiProposals, SayToPropose } from '../aiProposals';
import { PROJECT_STATES, PROJECT_STATE_LABELS, type Project } from '../../../shared/types';
import { AssetImage } from '../media';
import { allProjects, PROJECT_SORTS, projectSections, resumeProject, type ProjectSection, type ProjectSort, type SectionKey } from '../../../shared/projectOrder';

const SORT_KEY = 'sas.projectSort';
const COLLAPSED_KEY = 'sas.projectSectionsCollapsed';
const SHOW_ALL_KEY = 'sas.projectsShowAll';

function FavoriteMark() {
  return <span className="fav-mark" title="Favorite"><Icon name="star" size={18} /><span className="sr-only">Favorite</span></span>;
}

function Gallery({ list }: { list: Project[] }) {
  if (!list.length) return null;
  return (
    <ul className="gallery">
      {list.map((p) => (
        <li key={p.id}>
          <Link to={`/projects/${p.id}`} className="tile">
            <ProjectArt project={p} />
            <span className="tile-text">
              <span className="tile-words">
                <span className="tile-name">{p.name}</span>
                <span className="muted small">{p.type} · {PROJECT_STATE_LABELS[p.state]}</span>
              </span>
              {p.favorite && <FavoriteMark />}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function ProjectTable({ list }: { list: Project[] }) {
  return (
    <table className="list-table">
      <thead><tr><th scope="col">Project</th><th scope="col">Type</th><th scope="col">Status</th><th scope="col">Next action</th></tr></thead>
      <tbody>
        {list.map((p) => (
          <tr key={p.id}>
            <td>
              <Link to={`/projects/${p.id}`}><span className="swatch" style={{ background: p.color }} aria-hidden="true" /> {p.name}</Link>
              {p.favorite && <> <FavoriteMark /></>}
            </td>
            <td>{p.type}</td><td>{PROJECT_STATE_LABELS[p.state]}</td><td><span className="clamp">{splitNextAction(p)?.action ?? '—'}</span></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A heading that opens and closes its projects. */
function Section({ section, open, onToggle, layout }: { section: ProjectSection; open: boolean; onToggle: () => void; layout: 'gallery' | 'list' }) {
  const id = `projects-${section.key}`;
  return (
    <section className="project-section" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>
        <button type="button" className="section-toggle" aria-expanded={open} aria-controls={id} onClick={onToggle}>
          <Icon name="right" size={18} /> <span>{section.label} <span className="muted small">({section.projects.length})</span></span>
        </button>
      </h2>
      <div id={id} hidden={!open}>
        {open && (layout === 'gallery' ? <Gallery list={section.projects} /> : <ProjectTable list={section.projects} />)}
      </div>
    </section>
  );
}

export function ProjectsView() {
  const { search, navigate } = useRoute();
  const projects = useResource<Project[]>('/projects');
  const [filter, setFilter] = useState<string>('all');
  const [layout, setLayout] = useState<'gallery' | 'list'>('gallery');
  const creating = search.get('new') === '1';
  const setCreating = (v: boolean) => navigate(v ? '/projects?new=1' : '/projects', { replace: true });

  const [sort, setSortState] = useState<ProjectSort>(() => (localStorage.getItem(SORT_KEY) === 'name' ? 'name' : 'recent'));
  const setSort = (v: ProjectSort) => { setSortState(v); localStorage.setItem(SORT_KEY, v); };

  // One plain list from A to Z, without sections, filter or banner. Remembered on this device.
  const [showAll, setShowAllState] = useState(() => localStorage.getItem(SHOW_ALL_KEY) === '1');
  const setShowAll = (v: boolean) => { setShowAllState(v); localStorage.setItem(SHOW_ALL_KEY, v ? '1' : ''); };

  const matching = (projects.data ?? []).filter((p) => filter === 'all' || (filter === 'favorite' ? p.favorite : p.state === filter));
  const sections = projectSections(matching, sort);

  // Which sections are closed is remembered on this device. A filter starts with
  // everything open, so what it finds is never hidden, and leaves that alone.
  const [closed, setClosedState] = useState<string[]>(() => (localStorage.getItem(COLLAPSED_KEY) ?? '').split(',').filter(Boolean));
  const [closedInFilter, setClosedInFilter] = useState<string[]>([]);
  const shut = filter === 'all' ? closed : closedInFilter;
  const setShut = (keys: string[]) => {
    if (filter !== 'all') { setClosedInFilter(keys); return; }
    setClosedState(keys);
    localStorage.setItem(COLLAPSED_KEY, keys.join(','));
  };
  const toggle = (key: SectionKey) => setShut(shut.includes(key) ? shut.filter((k) => k !== key) : [...shut, key]);
  const allShut = sections.every((s) => shut.includes(s.key));
  // The banner shows the same project as Resume on the dashboard: the unfinished one used most recently, favorite or not.
  const hero = resumeProject(matching);

  return (
    <div className="page">
      <div className="row">
        <h1>My projects</h1>
        <button type="button" className="btn primary" onClick={() => setCreating(true)}><Icon name="plus" /> New project</button>
      </div>

      <AiProposals />

      <div className="toolbar">
        <label className="check"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show all projects</label>
        {!showAll && <><label className="field inline">Status
          <select value={filter} onChange={(e) => { setFilter(e.target.value); setClosedInFilter([]); }}>
            <option value="all">Any</option>
            <option value="favorite">Favorites</option>
            {PROJECT_STATES.map((s) => <option key={s} value={s}>{PROJECT_STATE_LABELS[s]}</option>)}
          </select>
        </label>
        <label className="field inline">Sort
          <select value={sort} onChange={(e) => setSort(e.target.value as ProjectSort)}>
            {PROJECT_SORTS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label></>}
        <div className="segmented" role="group" aria-label="Layout">
          <button type="button" aria-pressed={layout === 'gallery'} onClick={() => setLayout('gallery')}>Gallery</button>
          <button type="button" aria-pressed={layout === 'list'} onClick={() => setLayout('list')}>List</button>
        </div>
        {!showAll && sections.length > 0 && (
          <button type="button" className="btn" onClick={() => setShut(allShut ? [] : sections.map((s) => s.key))}>{allShut ? 'Expand all' : 'Collapse all'}</button>
        )}
      </div>

      {projects.error ? <ErrorRetry error={projects.error} onRetry={projects.reload} what="projects" /> :
        !projects.data ? <Loading /> :
        projects.data.length === 0 ? (
          <Empty>
            <p>No projects yet. Each project gets its own board, tasks, ideas and calendar.</p>
            <button type="button" className="btn primary" onClick={() => setCreating(true)}>Create your first project</button>
          </Empty>
        ) : showAll ? (
          <section className="project-section" aria-labelledby="projects-all-h">
            <h2 id="projects-all-h">All projects <span className="muted small">({projects.data.length})</span></h2>
            {layout === 'gallery' ? <Gallery list={allProjects(projects.data)} /> : <ProjectTable list={allProjects(projects.data)} />}
          </section>
        ) : matching.length === 0 ? <Empty>No projects match this filter.</Empty> : (
          <>
            {layout === 'gallery' && hero && (
              <Link to={`/projects/${hero.id}`} className="hero" style={{ ['--pc' as string]: hero.color }}>
                <span className="hero-body">
                  <span className="hero-name">{hero.name}{hero.favorite && <> <FavoriteMark /></>}</span>
                  <span className="hero-next clamp">{splitNextAction(hero)?.action || `${hero.type} · ${PROJECT_STATE_LABELS[hero.state]}`}</span>
                  <span className="btn primary"><Icon name="play" /> Resume</span>
                </span>
                {hero.logoAssetId && <AssetImage assetId={hero.logoAssetId} alt="" className="hero-logo" />}
              </Link>
            )}
            {sections.map((x) => <Section key={x.key} section={x} layout={layout} open={!shut.includes(x.key)} onToggle={() => toggle(x.key)} />)}
          </>
        )}

      <Dialog open={creating} title="New project" onClose={() => setCreating(false)}>
        <SayToPropose />
        <ProjectForm onDone={(p) => navigate(`/projects/${p.id}`)} />
      </Dialog>
    </div>
  );
}

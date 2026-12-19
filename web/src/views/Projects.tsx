import { useState } from 'react';
import { useResource } from '../data';
import { Link, useRoute } from '../router';
import { Dialog, Empty, ErrorRetry, Icon, Loading, ProjectArt } from '../ui';
import { ProjectForm } from '../forms';
import { PROJECT_STATES, PROJECT_STATE_LABELS, type Project } from '../../../shared/types';
import { AssetImage } from '../media';
import { groupProjects, PROJECT_SORTS, resumeProject, type ProjectSort } from '../../../shared/projectOrder';

const SORT_KEY = 'sas.projectSort';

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
            <td>{p.type}</td><td>{PROJECT_STATE_LABELS[p.state]}</td><td><span className="clamp">{p.nextAction ?? '—'}</span></td>
          </tr>
        ))}
      </tbody>
    </table>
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

  const matching = (projects.data ?? []).filter((p) => filter === 'all' || (filter === 'favorite' ? p.favorite : p.state === filter));
  const { current, completed } = groupProjects(matching, sort);
  // The banner shows the same project as Resume on the dashboard: the unfinished one used most recently, favorite or not.
  const hero = resumeProject(current);

  return (
    <div className="page">
      <div className="row">
        <h1>My projects</h1>
        <button type="button" className="btn primary" onClick={() => setCreating(true)}><Icon name="plus" /> New project</button>
      </div>

      <div className="toolbar">
        <label className="field inline">Show
          <select value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="all">All projects</option>
            <option value="favorite">Favorites</option>
            {PROJECT_STATES.map((s) => <option key={s} value={s}>{PROJECT_STATE_LABELS[s]}</option>)}
          </select>
        </label>
        <label className="field inline">Sort
          <select value={sort} onChange={(e) => setSort(e.target.value as ProjectSort)}>
            {PROJECT_SORTS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>
        <div className="segmented" role="group" aria-label="Layout">
          <button type="button" aria-pressed={layout === 'gallery'} onClick={() => setLayout('gallery')}>Gallery</button>
          <button type="button" aria-pressed={layout === 'list'} onClick={() => setLayout('list')}>List</button>
        </div>
      </div>

      {projects.error ? <ErrorRetry error={projects.error} onRetry={projects.reload} what="projects" /> :
        !projects.data ? <Loading /> :
        projects.data.length === 0 ? (
          <Empty>
            <p>No projects yet. Each project gets its own board, tasks, ideas and calendar.</p>
            <button type="button" className="btn primary" onClick={() => setCreating(true)}>Create your first project</button>
          </Empty>
        ) : matching.length === 0 ? <Empty>No projects match this filter.</Empty> : (
          <>
            {current.length > 0 && (layout === 'gallery' ? (
              <>
                {hero && (
                  <Link to={`/projects/${hero.id}`} className="hero" style={{ ['--pc' as string]: hero.color }}>
                    <span className="hero-body">
                      <span className="hero-name">{hero.name}{hero.favorite && <> <FavoriteMark /></>}</span>
                      <span className="hero-next clamp">{hero.nextAction || `${hero.type} · ${PROJECT_STATE_LABELS[hero.state]}`}</span>
                      <span className="btn primary"><Icon name="play" /> Resume</span>
                    </span>
                    {hero.logoAssetId && <AssetImage assetId={hero.logoAssetId} alt="" className="hero-logo" />}
                  </Link>
                )}
                <Gallery list={current.filter((p) => p.id !== hero?.id)} />
              </>
            ) : <ProjectTable list={current} />)}

            {completed.length > 0 && (
              <section className="completed-projects" aria-labelledby="completed-h">
                <h2 id="completed-h">Completed projects <span className="muted small">({completed.length})</span></h2>
                {layout === 'gallery' ? <Gallery list={completed} /> : <ProjectTable list={completed} />}
              </section>
            )}
          </>
        )}

      <Dialog open={creating} title="New project" onClose={() => setCreating(false)}>
        <ProjectForm onDone={(p) => navigate(`/projects/${p.id}`)} />
      </Dialog>
    </div>
  );
}

import { useState, type FormEvent, type ReactNode } from 'react';
import { useResource, useStudio, useWrite } from './data';
import { Dialog, Empty, ErrorRetry, Icon, Loading, SaveError } from './ui';
import { Markdown } from './markdown';
import { api } from './api';
import { AssetImage, saveBlob } from './media';
import { artworkFileName } from '../../shared/exportFormat';
import { TrashButton } from './trash';
import { NameField } from './projectForms';
import {
  APPROVAL_LABELS, ARTWORK_LABELS, DECISION_STATES, ITEM_KIND_LABELS, type AssetInfo, type Item, type RevisionEntry,
} from '../../shared/types';

export const parseTags = (text: string) => text.split(',').map((t) => t.trim()).filter(Boolean);

export function Tags({ tags }: { tags: string[] }) {
  if (!tags.length) return null;
  return <ul className="tag-list" aria-label="Tags">{tags.map((t) => <li key={t}>#{t}</li>)}</ul>;
}

/** Status shown as text (never color alone). */
export function Approval({ value }: { value: string | null }) {
  if (!value) return null;
  return <span className={'pill approval ' + value}>{APPROVAL_LABELS[value] ?? value}</span>;
}

export function LinkOut({ item }: { item: Item }) {
  if (!item.link) return null;
  return (
    <p className="link-out">
      <span className="muted small">{item.link.host}</span>
      <a href={item.link.url} target="_blank" rel="noopener noreferrer" className="btn small">
        Open in {item.link.provider === 'Website' ? 'browser' : item.link.provider} <Icon name="external" size={14} />
      </a>
    </p>
  );
}

const preview = (body: string, max = 220) => {
  const flat = body.replace(/[#>*_`|-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return flat.length > max ? flat.slice(0, max) + '…' : flat;
};

/** Downloads the original image exactly as it was uploaded, not the preview. */
export function DownloadImage({ title, asset, version = false }: { title: string; asset: AssetInfo | null; version?: boolean }) {
  const { ws, toast } = useStudio();
  const [busy, setBusy] = useState(false);
  if (!asset || asset.status !== 'ready') return null;
  const save = async () => {
    setBusy(true);
    try {
      saveBlob(await api.getBlob(`/api/w/${ws}/assets/${asset.id}/original`), artworkFileName(title, asset.version, asset.contentType));
    } catch (e) {
      toast('The image could not be downloaded: ' + (e instanceof Error ? e.message : 'unknown error'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className="btn small" onClick={() => void save()} disabled={busy} title="Download" aria-label={`Download ${title}${version ? `, version ${asset.version}` : ''}`}>
      <Icon name="download" size={16} /><span className="btn-label"> {busy ? 'Downloading…' : 'Download'}</span>
    </button>
  );
}

/** A card for any item. Artwork shows its thumbnail; links show their host and an external open button. */
export function ItemCard({ item, children, onOpen, full = false }: { item: Item; children?: ReactNode; onOpen?: () => void; full?: boolean }) {
  return (
    <article className={'card item-card kind-' + item.kind}>
      {item.kind === 'artwork' && (
        onOpen
          ? <button type="button" className="thumb-btn" onClick={onOpen} aria-label={`View ${item.title}`}><AssetImage assetId={item.asset?.id} alt={item.title} /></button>
          : <AssetImage assetId={item.asset?.id} alt={item.title} />
      )}
      <div className="row tight wrap">
        <span className="tag">{ITEM_KIND_LABELS[item.kind]}</span>
        <Approval value={item.approval} />
        {item.link?.private && <span className="pill">Private</span>}
        {item.decidedBy && <span className="muted small">by {item.decidedBy}</span>}
      </div>
      <h3>{onOpen && item.kind !== 'artwork' ? <button type="button" className="link-btn" onClick={onOpen}>{item.title}</button> : item.title}</h3>
      <LinkOut item={item} />
      {item.body && (full ? <Markdown text={item.body} /> : <p className="muted small">{preview(item.body)}</p>)}
      <Tags tags={item.tags} />
      {(children || item.kind === 'artwork') && (
        <div className="row end wrap">
          {item.kind === 'artwork' && <DownloadImage title={item.title} asset={item.asset} />}
          {children}
        </div>
      )}
    </article>
  );
}

/**
 * Edits an item's title, text, tags and status. A stale edit shows both
 * versions; the draft is kept until the user chooses.
 */
export function ItemEditor({ item, onDone }: { item: Item; onDone: () => void }) {
  const w = useWrite();
  const { toast } = useStudio();
  const [title, setTitle] = useState(item.title);
  const [body, setBody] = useState(item.body);
  const [tags, setTags] = useState(item.tags.join(', '));
  const [approval, setApproval] = useState(item.approval ?? '');
  const [decidedBy, setDecidedBy] = useState(item.decidedBy ?? '');
  const [url, setUrl] = useState(item.link?.url ?? '');
  const [isPrivate, setPrivate] = useState(!!item.link?.private);
  const [previewing, setPreviewing] = useState(false);
  const conflict = w.error?.code === 'conflict' ? (w.error.current as Item | undefined) : undefined;

  const save = async (e?: FormEvent, revision = item.revision) => {
    e?.preventDefault();
    const change: Record<string, unknown> = { revision, title, body, tags: parseTags(tags) };
    if (item.kind === 'artwork' || item.kind === 'decision') change.approval = approval || null;
    if (item.kind === 'decision') change.decidedBy = decidedBy;
    if (item.kind === 'link') { change.url = url; change.private = isPrivate; }
    const r = await w.run<Item>('PATCH', `/items/${item.id}`, change);
    if (r) { toast('Saved'); onDone(); }
  };
  const statuses = item.kind === 'artwork' ? ARTWORK_LABELS : item.kind === 'decision' ? DECISION_STATES : null;

  return (
    <form className="stack" onSubmit={save}>
      <label className="field">{item.kind === 'link' ? 'Label' : 'Title'}
        <input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={500} />
      </label>
      {item.kind === 'link' && (
        <>
          <label className="field">Web address<input type="url" value={url} onChange={(e) => setUrl(e.target.value)} required maxLength={2048} /></label>
          <label className="check"><input type="checkbox" checked={isPrivate} onChange={(e) => setPrivate(e.target.checked)} /> Private (left out of AI handoffs and exports by default)</label>
        </>
      )}
      {statuses && (
        <label className="field">Status
          <select value={approval} onChange={(e) => setApproval(e.target.value)}>
            {statuses.map((s) => <option key={s} value={s}>{APPROVAL_LABELS[s]}</option>)}
          </select>
        </label>
      )}
      {item.kind === 'decision' && <NameField id="edit-decided" label="Who made it" value={decidedBy} onChange={setDecidedBy} />}
      <div className="field">
        <div className="row tight">
          <label htmlFor={'body-' + item.id}>{item.kind === 'artwork' ? 'Caption' : item.kind === 'decision' ? 'Reasoning' : 'Text'} <span className="muted small">(Markdown)</span></label>
          <button type="button" className="btn small" aria-pressed={previewing} onClick={() => setPreviewing((p) => !p)}>{previewing ? 'Edit' : 'Preview'}</button>
        </div>
        {previewing
          ? <div className="md-preview">{body.trim() ? <Markdown text={body} /> : <p className="muted">Nothing to preview.</p>}</div>
          : <textarea id={'body-' + item.id} value={body} onChange={(e) => setBody(e.target.value)} rows={item.kind === 'note' ? 12 : 5} maxLength={20000} />}
      </div>
      <label className="field">Tags <span className="muted small">(separate with commas)</span>
        <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="lore, act one" />
      </label>
      {conflict && (
        <div className="conflict" role="alert">
          <p><strong>This changed elsewhere.</strong> Your draft is still here. Compare and choose.</p>
          <div className="two">
            <div><h4>Saved version</h4><p className="small"><strong>{conflict.title}</strong></p><p className="small pre">{preview(conflict.body, 400) || '(no text)'}</p></div>
            <div><h4>Your draft</h4><p className="small"><strong>{title}</strong></p><p className="small pre">{preview(body, 400) || '(no text)'}</p></div>
          </div>
          <div className="row end wrap">
            <button type="button" className="btn" onClick={onDone}>Keep saved version</button>
            <button type="button" className="btn primary" onClick={() => save(undefined, conflict.revision)} disabled={w.pending}>Save my draft over it</button>
          </div>
        </div>
      )}
      <SaveError error={conflict ? null : w.error} onRetry={save} />
      {!conflict && <button className="btn primary" disabled={w.pending}>{w.pending ? 'Saving…' : 'Save changes'}</button>}
      <TrashButton what="item" id={item.id} title={item.title} onDone={onDone} />
    </form>
  );
}

/** Earlier versions of an item. Restoring creates a new version, so nothing is lost. */
export function HistoryView({ item, onDone }: { item: Item; onDone: () => void }) {
  const revs = useResource<RevisionEntry[]>(`/items/${item.id}/revisions`);
  const w = useWrite();
  const { toast } = useStudio();
  const [open, setOpen] = useState<string | null>(null);
  const restore = async (r: RevisionEntry) => {
    const ok = await w.run('POST', `/items/${item.id}/restore`, { revisionId: r.id, revision: item.revision });
    if (ok) { toast('Earlier version restored'); onDone(); }
  };
  if (revs.error) return <ErrorRetry error={revs.error} onRetry={revs.reload} what="the history" />;
  if (!revs.data) return <Loading />;
  if (!revs.data.length) return <Empty>No earlier versions yet. Each saved edit keeps the version before it.</Empty>;
  return (
    <div className="stack">
      <ul className="history">
        {revs.data.map((r) => (
          <li key={r.id}>
            <div className="row">
              <span><strong>Version {r.entityRevision}</strong> <span className="muted small">{new Date(r.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })} · {r.authorName}</span></span>
              <span className="row tight">
                <button type="button" className="btn small" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}>{open === r.id ? 'Hide' : 'View'}</button>
                <button type="button" className="btn small" onClick={() => restore(r)} disabled={w.pending}>Restore</button>
              </span>
            </div>
            {open === r.id && (
              <div className="md-preview">
                <h4>{r.snapshot.title}</h4>
                {r.snapshot.body ? <Markdown text={r.snapshot.body} /> : <p className="muted">(no text)</p>}
                <Tags tags={r.snapshot.tags ?? []} />
              </div>
            )}
          </li>
        ))}
      </ul>
      {w.error?.code === 'conflict' && <p className="save-error" role="alert">This item changed while you were looking. Close and reopen the history to restore.</p>}
      <SaveError error={w.error?.code === 'conflict' ? null : w.error} />
    </div>
  );
}

/** Edit and History dialogs for an item, opened from any list. */
/** The whole item, to read: full text, artwork at full size, its link and tags. */
function ItemViewer({ item, onEdit, onShowTab, tabName }: { item: Item; onEdit: () => void; onShowTab?: () => void; tabName?: string }) {
  return (
    <div className="stack item-viewer">
      <div className="row tight wrap">
        <span className="tag">{ITEM_KIND_LABELS[item.kind]}</span>
        <Approval value={item.approval} />
        {item.link?.private && <span className="pill">Private</span>}
        {item.decidedBy && <span className="muted small">by {item.decidedBy}</span>}
      </div>
      {item.kind === 'artwork' && <AssetImage assetId={item.asset?.id} alt={item.title} part="original" className="viewer-art" />}
      <LinkOut item={item} />
      {item.body ? <Markdown text={item.body} /> : item.kind !== 'artwork' && item.kind !== 'link' && <p className="muted">No text yet.</p>}
      <Tags tags={item.tags} />
      <div className="row wrap">
        <button type="button" className="btn primary" onClick={onEdit} autoFocus><Icon name="edit" size={16} /> Edit</button>
        {item.kind === 'artwork' && <DownloadImage title={item.title} asset={item.asset} />}
        {onShowTab && tabName && <button type="button" className="btn" onClick={onShowTab}>Show in {tabName}</button>}
      </div>
    </div>
  );
}

/** The project tab where each kind of item lives. */
export const TAB_FOR_KIND: Record<Item['kind'], string> = {
  artwork: 'Artwork', note: 'Notes', link: 'Links', decision: 'Decisions', idea: 'Ideas', task: 'Tasks',
};

/** Where an item is found in its project. Pictures uploaded as a logo or cover are in Edit project. */
export const itemPlace = (projectId: string, item: Pick<Item, 'kind' | 'artRole'>): string =>
  `/projects/${projectId}?${item.artRole ? 'edit=images' : `tab=${TAB_FOR_KIND[item.kind]}`}`;

export function useItemDialogs(opts: { onShowTab?: (item: Item) => void } = {}) {
  const [editing, setEditing] = useState<Item | null>(null);
  const [history, setHistory] = useState<Item | null>(null);
  const [viewing, setViewing] = useState<Item | null>(null);
  const element = (
    <>
      <Dialog open={!!viewing} title={viewing?.title ?? ''} onClose={() => setViewing(null)}>
        {viewing && (
          <ItemViewer item={viewing} tabName={viewing.artRole ? 'Edit project' : TAB_FOR_KIND[viewing.kind]}
            onEdit={() => { setEditing(viewing); setViewing(null); }}
            onShowTab={opts.onShowTab ? () => { const v = viewing; setViewing(null); opts.onShowTab!(v); } : undefined} />
        )}
      </Dialog>
      <Dialog open={!!editing} title={editing ? `Edit ${ITEM_KIND_LABELS[editing.kind].toLowerCase()}` : ''} onClose={() => setEditing(null)}>
        {editing && <ItemEditor item={editing} onDone={() => setEditing(null)} />}
      </Dialog>
      <Dialog open={!!history} title={history ? `History: ${history.title}` : ''} onClose={() => setHistory(null)}>
        {history && <HistoryView item={history} onDone={() => setHistory(null)} />}
      </Dialog>
    </>
  );
  return { edit: setEditing, history: setHistory, view: setViewing, element };
}

export function EditButtons({ item, dialogs }: { item: Item; dialogs: ReturnType<typeof useItemDialogs> }) {
  return (
    <>
      <button type="button" className="btn small" onClick={() => dialogs.edit(item)} aria-label={`Edit ${item.title}`} title="Edit"><Icon name="edit" size={16} /><span className="btn-label"> Edit</span></button>
      {item.revision > 1 && (
        <button type="button" className="btn small" onClick={() => dialogs.history(item)} aria-label={`History of ${item.title}`} title="History"><Icon name="history" size={16} /><span className="btn-label"> History</span></button>
      )}
    </>
  );
}

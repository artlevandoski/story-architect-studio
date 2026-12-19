import { Fragment, type ReactNode } from 'react';
import { checkLink } from '../../shared/links';

// A small Markdown renderer that builds React elements directly. No HTML string
// is ever injected, so note content cannot run script or add markup; links are
// limited to http(s) and open in a new tab without referrer.
//
// Supported: headings, paragraphs, bullet, numbered and task lists, block
// quotes, fenced code, horizontal rules, simple tables, and inline **bold**,
// *italic*, `code` and [links](https://...).

function inline(text: string, keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*|_[^_\s][^_]*_)|(\[[^\]]+\]\([^)\s]+\))|(https?:\/\/[^\s<>()]+)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const k = `${keyBase}-${n++}`;
    const tok = m[0];
    if (m[1]) out.push(<code key={k}>{tok.slice(1, -1)}</code>);
    else if (m[2]) out.push(<strong key={k}>{inline(tok.slice(2, -2), k)}</strong>);
    else if (m[3]) out.push(<em key={k}>{inline(tok.slice(1, -1), k)}</em>);
    else {
      const lm = m[4] ? /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(tok) : null;
      const label = lm ? lm[1]! : tok;
      const check = checkLink(lm ? lm[2] : tok);
      out.push(check.ok
        ? <a key={k} href={check.url} target="_blank" rel="noopener noreferrer">{label}</a>
        : <Fragment key={k}>{label}</Fragment>);
    }
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const isTableSep = (line: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);
const cells = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

export function Markdown({ text, className = '' }: { text: string; className?: string }) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let b = 0;
  const key = () => `b${b++}`;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) { i++; continue; }

    if (/^```/.test(line)) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i]!)) code.push(lines[i++]!);
      i++;
      blocks.push(<pre key={key()}><code>{code.join('\n')}</code></pre>);
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      // Notes sit inside a page that already has h1/h2, so headings start at h3.
      const level = Math.min(6, h[1]!.length + 2);
      const Tag = `h${level}` as 'h3';
      blocks.push(<Tag key={key()}>{inline(h[2]!, key())}</Tag>);
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { blocks.push(<hr key={key()} />); i++; continue; }
    if (/^\s*>/.test(line)) {
      const q: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i]!)) q.push(lines[i++]!.replace(/^\s*>\s?/, ''));
      blocks.push(<blockquote key={key()}><Markdown text={q.join('\n')} /></blockquote>);
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]!)) {
      const head = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.includes('|') && lines[i]!.trim()) rows.push(cells(lines[i++]!));
      const k = key();
      blocks.push(
        <div className="md-table" key={k}>
          <table>
            <thead><tr>{head.map((c, j) => <th key={j} scope="col">{inline(c, `${k}h${j}`)}</th>)}</tr></thead>
            <tbody>{rows.map((r, ri) => <tr key={ri}>{head.map((_, j) => <td key={j}>{inline(r[j] ?? '', `${k}r${ri}c${j}`)}</td>)}</tr>)}</tbody>
          </table>
        </div>,
      );
      continue;
    }
    const listRe = /^\s*([-*+]|\d+[.)])\s+(.*)$/;
    if (listRe.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const itemsOut: ReactNode[] = [];
      while (i < lines.length && listRe.test(lines[i]!) && /^\s*\d/.test(lines[i]!) === ordered) {
        const content = listRe.exec(lines[i]!)![2]!;
        const task = /^\[( |x|X)\]\s*(.*)$/.exec(content);
        const k = key();
        itemsOut.push(task
          ? <li key={k} className="md-task"><input type="checkbox" checked={task[1] !== ' '} readOnly disabled aria-label={task[1] !== ' ' ? 'Done' : 'Not done'} /> {inline(task[2]!, k)}</li>
          : <li key={k}>{inline(content, k)}</li>);
        i++;
      }
      blocks.push(ordered ? <ol key={key()}>{itemsOut}</ol> : <ul key={key()}>{itemsOut}</ul>);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^(#{1,4}\s|```|\s*>|\s*([-*+]|\d+[.)])\s)/.test(lines[i]!)) para.push(lines[i++]!);
    if (!para.length) { para.push(line); i++; }
    const k = key();
    blocks.push(<p key={k}>{para.flatMap((l, j) => (j ? [<br key={`${k}br${j}`} />, ...inline(l, `${k}l${j}`)] : inline(l, `${k}l${j}`)))}</p>);
  }
  return <div className={'md ' + className}>{blocks}</div>;
}

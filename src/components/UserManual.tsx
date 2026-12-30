import { useState, useRef } from 'react';
import quick from '../../docs/QUICK_START.md?raw';
import en from '../../docs/USER_MANUAL.md?raw';
import zh from '../../docs/USER_GUIDE.zh-CN.md?raw';
import board from '../../docs/assets/board-0540.png';
import edit from '../../docs/assets/quick-edit-0540.png';
import { DetailDialog } from './DetailDialog';
import './UserManual.css';

const guides = { 'Quick Start': quick, 'English manual': en, 中文手册: zh };
const topics = [
  ['SAP Import', '4.3 SAP'],
  ['Orders', 'Edit order and'],
  ['Auto Planning', '7.1 Generate'],
  ['Quick Edit', 'Quick edit'],
  ['Production Recording', 'Start and record partial output'],
  ['Stock Management', 'Stock balances and policies'],
];
const sections = (raw: string) =>
  raw
    .replace(/\r/g, '')
    .split(/^#{1,4} /m)
    .filter(Boolean)
    .map((s) => {
      const [title, ...rest] = s.trim().split('\n');
      return {
        title,
        body: rest
          .join('\n')
          .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
          .replaceAll('**', '')
          .replaceAll('`', ''),
      };
    })
    .filter((s) => s.body.trim() && s.title !== 'Contents');

export function UserManual({ close }: { close: () => void }) {
  const [guide, setGuide] = useState<keyof typeof guides>('Quick Start');
  const [q, setQ] = useState('');
  const [section, setSection] = useState('');
  const article = useRef<HTMLElement>(null);
  const items = sections(guides[guide]).filter((s) =>
    (s.title + ' ' + s.body).toLowerCase().includes(q.toLowerCase().trim()),
  );
  const selected = items.find((i) => i.title === section) ?? items[0];
  const reset = () => {
    article.current?.scrollTo(0, 0);
  };
  return (
    <DetailDialog
      title="User manual"
      subtitle="Millplan · Available offline"
      closeLabel="Close manual"
      onClose={close}
    >
      <div className="mill-guide">
        <div className="guide-tools">
          <select
            aria-label="Guide language and edition"
            value={guide}
            onChange={(e) => {
              setGuide(e.target.value as keyof typeof guides);
              setSection('');
              setQ('');
              reset();
            }}
          >
            {Object.keys(guides).map((g) => (
              <option key={g}>{g}</option>
            ))}
          </select>
          <input
            type="search"
            aria-label="Search manual"
            placeholder="Search this guide"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setSection('');
              reset();
            }}
          />
        </div>
        <div className="guide-shortcuts">
          {topics.map(([label, target]) => (
            <button
              key={label}
              onClick={() => {
                setGuide('English manual');
                setQ('');
                setSection(
                  sections(en).find((s) => s.title.toLowerCase().includes(target.toLowerCase()))?.title ?? '',
                );
                reset();
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="guide-columns">
          <div className="guide-index">
            {items.map((s) => (
              <button
                key={s.title}
                aria-current={s === selected}
                onClick={() => {
                  setSection(s.title);
                  reset();
                }}
              >
                {s.title}
              </button>
            ))}
          </div>
          <article ref={article} tabIndex={0}>
            {selected ? (
              <>
                <h3>{selected.title}</h3>
                {selected.body
                  .split('\n')
                  .map((l, i) =>
                    l.startsWith('!') ? (
                      <img key={i} alt={l.slice(1)} src={l.includes('Quick edit') ? edit : board} />
                    ) : l.trim() && !/^\|[ |:-]+$/.test(l) ? (
                      <p key={i}>{l.replace(/^\||\|$/g, '').replaceAll(' | ', ' · ')}</p>
                    ) : null,
                  )}
                {/planning board|create a production plan|stock-aware draft/i.test(selected.title) &&
                  !selected.body.includes('!') && <img src={board} alt="Four-line schedule" />}
              </>
            ) : (
              <p>No matching section. Try a shorter search.</p>
            )}
          </article>
        </div>
      </div>
    </DetailDialog>
  );
}

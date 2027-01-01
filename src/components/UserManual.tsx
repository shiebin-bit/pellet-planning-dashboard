import { useRef, useState, useEffect, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { BookOpen, ChevronLeft, ChevronRight, Compass, Search, X, ZoomIn } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { useModal } from './useModal';
import { groups, tasks, type Language } from './operatorGuide';
import './UserManual.css';

type Mode = 'idle' | 'book' | 'tour';
function preference(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* Still works for the current session. */
  }
}
export function useHelp() {
  const { user, canEdit } = useAuth();
  // Only a language and dismissal flag, scoped to this account on this device.
  const key = 'operator-guide:' + user?.id;
  const [mode, setMode] = useState<Mode>('idle');
  const bookmark = useRef<{ task: (typeof tasks)[number]; index: number } | null>(null);
  const [invite, setInvite] = useState(() => !preference(key));
  const [lang, setLang] = useState<Language>(() => (preference(key + ':lang') === 'zh' ? 'zh' : 'en'));
  const zh = lang === 'zh';
  const language = (
    <button
      className="guide-language"
      onClick={() => {
        const next = zh ? 'en' : 'zh';
        setLang(next);
        remember(key + ':lang', next);
      }}
    >
      {zh ? 'English' : '中文'}
    </button>
  );
  const dismiss = () => {
    setInvite(false);
    remember(key, 'seen');
    setMode('idle');
  };
  const tour = () => setMode('tour');
  return {
    open: () => setMode('book'),
    touring: mode === 'tour',
    prompt: invite && mode === 'idle' && (
      <aside className="guide-invite" aria-label="Guided tour">
        <Compass size={20} />
        <strong>
          {zh ? '第一次用 Millplan？要看看常用功能在哪里吗？' : 'New to Millplan? Take a quick look around.'}
        </strong>
        {language}
        <button onClick={dismiss}>{zh ? '跳过' : 'Skip'}</button>
        <button className="guide-primary" onClick={tour}>
          {zh ? '开始引导' : 'Start tour'}
        </button>
      </aside>
    ),
    overlay:
      mode === 'book' ? (
        <UserManual {...{ lang, language, canEdit, tour, bookmark }} close={() => setMode('idle')} />
      ) : mode === 'tour' ? (
        <Tour {...{ zh, canEdit, dismiss }} />
      ) : null,
  };
}

type BookProps = {
  bookmark: React.RefObject<{ task: (typeof tasks)[number]; index: number } | null>;
  lang: Language;
  language: React.ReactNode;
  canEdit: boolean;
  close: () => void;
  tour: () => void;
};
function UserManual({ bookmark, lang, language, canEdit, close, tour }: BookProps) {
  const zh = lang === 'zh';
  const available = tasks.filter((t) => canEdit || !t.admin);
  const saved = bookmark.current && available.includes(bookmark.current.task) ? bookmark.current : null;
  const [task, setTask] = useState(saved?.task ?? available[0]);
  const [index, setIndex] = useState(saved?.index ?? 0);
  useEffect(() => {
    bookmark.current = { task, index };
  }, [task, index, bookmark]);
  const [query, setQuery] = useState('');
  const [directory, setDirectory] = useState(!saved);
  const [zoom, setZoom] = useState(false);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const article = useRef<HTMLElement>(null);
  const dialog = useModal(close, true);
  const matches = available.filter((t) => {
    const terms = [groups[t.group], t.title, ...t.steps.flatMap((s) => [s.title, s.instruction])]
      .flatMap((s) => [s.en, s.zh])
      .join(' ')
      .toLowerCase();
    return query
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .every((word) => terms.includes(word));
  });
  const selected = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!query) selected.current?.scrollIntoView({ block: 'nearest' });
  }, [task, query, directory, lang]);
  const step = task.steps[index];
  const total = task.steps.length;
  const contents = () => {
    setDirectory(true);
    setQuery('');
    requestAnimationFrame(() => search.current?.focus());
  };
  const move = (amount: number) => setIndex((i) => Math.min(total - 1, Math.max(0, i + amount)));
  useLayoutEffect(() => {
    article.current?.scrollTo(0, 0);
  }, [task, index, lang]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        zoom ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.target instanceof HTMLInputElement ||
        !article.current?.offsetWidth
      )
        return;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        move(e.key === 'ArrowLeft' ? -1 : 1);
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [zoom, total]);
  const enlarge = zh ? '放大截图' : 'Enlarge image';
  return createPortal(
    <div
      className="guide-layer"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <section
        ref={dialog}
        className="guide-book"
        aria-label={zh ? '操作手册' : 'User manual'}
        role="dialog"
        aria-modal="true"
        lang={zh ? 'zh-CN' : 'en'}
        tabIndex={-1}
      >
        <div className="guide-top">
          <BookOpen size={23} />
          <strong>{zh ? '操作手册' : 'User manual'}</strong>
          <span>{canEdit ? 'Admin' : zh ? 'Viewer · 只读' : 'Viewer · Read only'}</span>
          {language}
          <button onClick={tour}>
            <Compass size={17} />
            {zh ? '界面引导' : 'Guided tour'}
          </button>
          <button aria-label={zh ? '关闭手册' : 'Close manual'} onClick={close}>
            <X size={21} />
          </button>
        </div>
        <div className={'guide-pages ' + (directory ? 'show-directory' : '')}>
          <div className="guide-directory">
            <label>
              <Search size={18} />
              <input
                type="search"
                ref={search}
                aria-label={zh ? '搜索手册' : 'Search manual'}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={zh ? '搜索任务或按钮' : 'Find a task or button'}
              />
            </label>
            <div className="guide-links">
              {!matches.length && (
                <p>{zh ? '没有找到。试试 DO、库存或 PM。' : 'No matches. Try DO, stock or PM.'}</p>
              )}
              {matches.map((t, i) => (
                <div key={t.title.en}>
                  {matches[i - 1]?.group !== t.group && <h3>{groups[t.group][lang]}</h3>}
                  <button
                    ref={t === task ? selected : undefined}
                    aria-current={t === task}
                    onClick={() => {
                      if (t !== task) setIndex(0);
                      setTask(t);
                      setDirectory(false);
                      setQuery('');
                      requestAnimationFrame(() => article.current?.focus());
                    }}
                  >
                    {t.title[lang]}
                    <ChevronRight size={15} />
                  </button>
                </div>
              ))}
            </div>
          </div>
          <div
            className="guide-reader"
            onTouchStart={(e) => {
              const p = e.touches[0];
              touch.current = e.touches.length === 1 ? { x: p.clientX, y: p.clientY } : null;
            }}
            onTouchCancel={() => (touch.current = null)}
            onTouchEnd={(e) => {
              const start = touch.current;
              touch.current = null;
              if (!start || e.touches.length) return;
              const p = e.changedTouches[0],
                dx = p.clientX - start.x;
              if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(p.clientY - start.y) * 1.4)
                move(dx < 0 ? 1 : -1);
            }}
          >
            <div className="guide-path">
              <button className="guide-contents" onClick={contents}>
                <ChevronLeft size={16} />
                {zh ? '目录' : 'Tasks'}
              </button>
              <strong>{task.title[lang]}</strong>
              <span>
                {index + 1} / {total}
              </span>
            </div>
            <progress value={index + 1} max={total} aria-label={zh ? '步骤进度' : 'Step progress'} />
            <article ref={article} tabIndex={-1} aria-live="polite" aria-atomic="true">
              <h2>{step.title[lang]}</h2>
              <p>{step.instruction[lang]}</p>
              <button className="guide-example" onClick={() => setZoom(true)} aria-label={enlarge}>
                <img src={step.image} alt={step.title[lang]} draggable={false} />
              </button>
            </article>
            <div className="guide-bottom">
              <button onClick={() => move(-1)} disabled={!index}>
                <ChevronLeft size={17} />
                {zh ? '上一步' : 'Back'}
              </button>
              <button onClick={() => setZoom(true)}>
                <ZoomIn size={17} />
                {zh ? '放大' : 'Zoom'}
              </button>
              {index + 1 < total ? (
                <button className="guide-primary" onClick={() => move(1)}>
                  {zh ? '下一步' : 'Next'}
                  <ChevronRight size={17} />
                </button>
              ) : (
                <button className="guide-primary" onClick={contents}>
                  {zh ? '返回目录' : 'All tasks'}
                </button>
              )}
            </div>
          </div>
        </div>
        {zoom && <Zoom src={step.image} alt={step.title[lang]} zh={zh} close={() => setZoom(false)} />}
      </section>
    </div>,
    document.body,
  );
}

function Zoom({ src, alt, zh, close }: { src: string; alt: string; zh: boolean; close: () => void }) {
  const dialog = useModal(close, true);
  return createPortal(
    <div
      className="guide-layer guide-zoom"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <section ref={dialog} role="dialog" aria-modal="true" aria-label={alt} tabIndex={-1}>
        <div className="guide-top">
          <strong>{alt}</strong>
          <button onClick={close}>
            <X size={18} />
            {zh ? '关闭' : 'Close'}
          </button>
        </div>
        <div className="guide-zoom-scroll" tabIndex={0}>
          <img src={src} alt={alt} />
        </div>
      </section>
    </div>,
    document.body,
  );
}

function Tour({ zh, canEdit, dismiss }: { zh: boolean; canEdit: boolean; dismiss: () => void }) {
  const stops = [
    ['overview', 'See what each line is making now.', '查看每条线现在做什么。'],
    [
      'data',
      canEdit ? 'Import SAP orders and confirm quantities.' : 'Look up a DO and check its progress.',
      canEdit ? '导入 SAP 订单，确认实际需求。' : '查询 DO 和订单进度。',
    ],
    ['stock', 'Check how much stock is available.', '查产品还有多少可用库存。'],
    [
      'planning',
      canEdit ? 'Plan batches, start a line and record output.' : 'See which batch runs next on each PM.',
      canEdit ? '排批次、开工和报产。' : '查看每条 PM 的下一批任务。',
    ],
    ['history', 'Find past production and export reports.', '查生产记录，导出报表。'],
    [
      'handover',
      canEdit ? 'Leave instructions for the next shift.' : 'Read notes from the previous shift.',
      canEdit ? '写下下一班要跟进的事。' : '阅读上一班留下的事项。',
    ],
    ['manual', 'Find step-by-step help or restart this tour.', '查看图文步骤，或重新打开引导。'],
  ];
  const [index, setIndex] = useState(0);
  const [id, en, cn] = stops[index];
  const dialog = useModal(dismiss, true);
  const [box, setBox] = useState<DOMRect>();
  useLayoutEffect(() => {
    const target = document.querySelector<HTMLElement>('[data-guide="' + id + '"]');
    if (!target) return;
    const update = () => setBox(target.getBoundingClientRect());
    const menu = target.closest('aside');
    if (menu) {
      const rect = target.getBoundingClientRect();
      if (rect.bottom > innerHeight - 6 || rect.top < 6) menu.scrollTop += rect.top - innerHeight / 2;
    }
    update();
    const observer = new ResizeObserver(update);
    observer.observe(target);
    if (dialog.current) observer.observe(dialog.current);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [id]);
  const width = Math.min(innerWidth - 24, 366);
  const height = dialog.current?.offsetHeight ?? 170;
  const alongside = box && box.right + width + 32 < innerWidth;
  const top = box
    ? alongside
      ? box.top - 24
      : box.top > height + 30
        ? box.top - height - 16
        : box.bottom + 16
    : 12;
  const last = index === stops.length - 1;
  return createPortal(
    <div className="guide-tour">
      {box && (
        <div
          className="guide-target"
          style={{ left: box.left - 3, top: box.top - 3, width: box.width + 6, height: box.height + 6 }}
        />
      )}
      <section
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-label="Guided tour"
        tabIndex={-1}
        style={{
          width,
          left: alongside ? box.right + 18 : 12,
          top: Math.max(10, Math.min(innerHeight - height - 10, top)),
        }}
      >
        <div aria-live="polite">
          <strong>{document.querySelector<HTMLElement>('[data-guide="' + id + '"]')?.title}</strong>
          <span>
            {index + 1} / {stops.length}
          </span>
          <p>{zh ? cn : en}</p>
        </div>
        <div className="guide-bottom">
          <button onClick={dismiss}>{zh ? '跳过' : 'Skip'}</button>
          <button disabled={!index} onClick={() => setIndex(index - 1)}>
            {zh ? '上一步' : 'Back'}
          </button>
          <button className="guide-primary" onClick={() => (last ? dismiss() : setIndex(index + 1))}>
            {last ? (zh ? '完成' : 'Finish') : zh ? '下一步' : 'Next'}
          </button>
        </div>
      </section>
    </div>,
    document.body,
  );
}

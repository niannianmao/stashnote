import { Fragment, type ReactNode } from 'react';
import { Check, Copy, ExternalLink } from 'lucide-react';
import { copyText, openExternalUrl } from '../shared';
import type { TranslationKey } from '../i18n';

interface Props {
  content: string;
  t: (key: TranslationKey) => string;
  onToggleTask?: (nextContent: string) => void;
  onCopied?: (msg: string) => void;
}

function renderInline(text: string): ReactNode[] {
  const tokenRe = /(`[^`]+`|\*\*[^*]+\*\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|https?:\/\/[^\s<>()]+)/g;
  const nodes: ReactNode[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > last) {
      nodes.push(<Fragment key={key++}>{text.slice(last, match.index)}</Fragment>);
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(<code key={key++} className="md-inline-code">{token.slice(1, -1)}</code>);
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    } else if (match[2] && match[3]) {
      const url = match[3];
      nodes.push(
        <button
          key={key++}
          type="button"
          className="md-link"
          onClick={(e) => {
            e.stopPropagation();
            void openExternalUrl(url);
          }}
        >
          <span>{match[2]}</span>
          <ExternalLink size={11} />
        </button>,
      );
    } else {
      const url = token;
      nodes.push(
        <button
          key={key++}
          type="button"
          className="md-link"
          onClick={(e) => {
            e.stopPropagation();
            void openExternalUrl(url);
          }}
        >
          <span>{url}</span>
          <ExternalLink size={11} />
        </button>,
      );
    }
    last = match.index + token.length;
  }
  if (last < text.length) {
    nodes.push(<Fragment key={key++}>{text.slice(last)}</Fragment>);
  }
  return nodes;
}

export function NotePreview({ content, t, onToggleTask, onCopied }: Props) {
  const lines = content.split(/\r?\n/);

  const toggleLine = (lineIndex: number) => {
    if (!onToggleTask) return;
    const next = [...lines];
    const current = next[lineIndex];
    if (/^(\s*[-*]\s+)\[ \]/.test(current)) {
      next[lineIndex] = current.replace(/^(\s*[-*]\s+)\[ \]/, '$1[x]');
    } else if (/^(\s*[-*]\s+)\[[xX]\]/.test(current)) {
      next[lineIndex] = current.replace(/^(\s*[-*]\s+)\[[xX]\]/, '$1[ ]');
    } else {
      return;
    }
    onToggleTask(next.join('\n'));
  };

  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    if (line.trimStart().startsWith('```')) {
      const lang = line.trimStart().slice(3).trim();
      const codeLines: string[] = [];
      const startIdx = i;
      i += 1;
      while (i < lines.length && !lines[i].trimStart().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const codeText = codeLines.join('\n');
      blocks.push(
        <div className="md-code-block" key={`code-${startIdx}`}>
          <div className="md-code-head">
            <span>{lang || 'code'}</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void copyText(codeText).then(() => onCopied?.(t('copied')));
              }}
            >
              <Copy size={12} />{t('copy')}
            </button>
          </div>
          <pre><code>{codeText}</code></pre>
        </div>,
      );
      continue;
    }

    // Empty line
    if (!line.trim()) {
      blocks.push(<div className="md-spacer" key={`sp-${i}`} />);
      i += 1;
      continue;
    }

    // Heading
    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      blocks.push(
        <div className={`md-h md-h${level}`} key={`h-${i}`}>
          {renderInline(heading[2])}
        </div>,
      );
      i += 1;
      continue;
    }

    // Checklist item: - [ ] or - [x]
    const task = line.match(/^(\s*)[-*]\s+\[([ xX])\]\s*(.*)$/);
    if (task) {
      const checked = task[2].toLowerCase() === 'x';
      const lineIdx = i;
      blocks.push(
        <div
          key={`task-${lineIdx}`}
          className={`md-task ${checked ? 'is-done' : ''}`}
          onClick={(e) => {
            e.stopPropagation();
            toggleLine(lineIdx);
          }}
        >
          <button
            type="button"
            className={`md-checkbox ${checked ? 'checked' : ''}`}
            aria-label="toggle task"
          >
            {checked && <Check size={11} />}
          </button>
          <span className="md-task-text">{renderInline(task[3])}</span>
        </div>,
      );
      i += 1;
      continue;
    }

    // Bullet list
    const bullet = line.match(/^\s*[-*]\s+(.+)$/);
    if (bullet) {
      blocks.push(
        <div className="md-li" key={`li-${i}`}>
          <span className="md-bullet">•</span>
          <span>{renderInline(bullet[1])}</span>
        </div>,
      );
      i += 1;
      continue;
    }

    // Blockquote
    const quote = line.match(/^>\s?(.*)$/);
    if (quote) {
      blocks.push(
        <blockquote className="md-quote" key={`q-${i}`}>
          {renderInline(quote[1])}
        </blockquote>,
      );
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^[-*_]{3,}$/.test(line.trim())) {
      blocks.push(<hr className="md-hr" key={`hr-${i}`} />);
      i += 1;
      continue;
    }

    // Normal paragraph line
    blocks.push(
      <p className="md-p" key={`p-${i}`}>
        {renderInline(line)}
      </p>,
    );
    i += 1;
  }

  return <div className="note-preview">{blocks}</div>;
}

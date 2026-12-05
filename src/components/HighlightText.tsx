import { Fragment } from 'react';

interface Props {
  text: string;
  query: string;
}

export function HighlightText({ text, query }: Props) {
  const keyword = query.trim();
  if (!keyword || !text) return <>{text}</>;

  const lowerText = text.toLowerCase();
  const lowerKey = keyword.toLowerCase();
  const parts: { value: string; match: boolean }[] = [];
  let start = 0;

  while (start < text.length) {
    const idx = lowerText.indexOf(lowerKey, start);
    if (idx === -1) {
      parts.push({ value: text.slice(start), match: false });
      break;
    }
    if (idx > start) {
      parts.push({ value: text.slice(start, idx), match: false });
    }
    parts.push({ value: text.slice(idx, idx + keyword.length), match: true });
    start = idx + keyword.length;
  }

  return (
    <>
      {parts.map((part, i) => (
        part.match
          ? <mark key={i} className="search-mark">{part.value}</mark>
          : <Fragment key={i}>{part.value}</Fragment>
      ))}
    </>
  );
}

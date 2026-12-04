import type { CSSProperties, ReactElement } from 'react';

export type IconKind = 'brand' | 'note' | 'account' | 'archive' | 'recycle';

const TEAL = '#29A9C4';
const ORANGE = '#FFB73A';

const common = {
  fill: 'none',
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  strokeWidth: 1.8,
};

function Brand() {
  return (
    <>
      <path d="M19.2 9.8A7.8 7.8 0 0 0 5.4 6.2" stroke={ORANGE} strokeWidth="2.2" fill="none" strokeLinecap="round" />
      <path d="M4.8 14.2A7.8 7.8 0 0 0 18.6 17.8" stroke={TEAL} strokeWidth="2.2" fill="none" strokeLinecap="round" />
      <circle cx="15" cy="9" r="2" fill={ORANGE} />
      <circle cx="9" cy="15" r="2" fill={TEAL} />
    </>
  );
}

function Note() {
  return (
    <>
      <path d="M6 3.8h8.2L18.5 8v12.2H6z" stroke={TEAL} {...common} />
      <path d="M14 3.8V8h4.5" stroke={TEAL} {...common} />
      <path d="M9 11.5h6.5M9 14.5h6.5M9 17.5h4" stroke={ORANGE} strokeWidth="1.9" strokeLinecap="round" />
    </>
  );
}

function Account() {
  return (
    <>
      <rect x="3.5" y="5" width="17" height="14" rx="2.5" stroke={TEAL} {...common} />
      <circle cx="9" cy="10.5" r="2.2" stroke={TEAL} {...common} />
      <path d="M5.6 16.2c.7-1.7 2-2.5 3.4-2.5s2.7.8 3.4 2.5" stroke={TEAL} {...common} />
      <path d="M14.6 14.4h4.2v3.4h-4.2z" stroke={ORANGE} {...common} strokeWidth="1.7" />
      <path d="M15.5 14.4v-1.2a1.2 1.2 0 0 1 2.4 0v1.2" stroke={ORANGE} {...common} strokeWidth="1.7" />
    </>
  );
}

function Archive() {
  return (
    <>
      <rect x="3.5" y="7" width="17" height="12.5" rx="2" stroke={TEAL} {...common} />
      <path d="M2.8 4.2h18.4v3H2.8z" stroke={TEAL} {...common} />
      <path d="M9.5 11h5" stroke={ORANGE} strokeWidth="2" strokeLinecap="round" />
    </>
  );
}

function Recycle() {
  return (
    <>
      <path d="M5.3 9.2A7.4 7.4 0 0 1 18 7.6" stroke={TEAL} {...common} />
      <path d="M18.7 14.8A7.4 7.4 0 0 1 6 16.4" stroke={TEAL} {...common} />
      <path d="M18 4.6v3.2h-3.2M6 19.4v-3.2h3.2" stroke={ORANGE} {...common} strokeWidth="1.9" />
    </>
  );
}

const shapes: Record<IconKind, () => ReactElement> = {
  brand: Brand,
  note: Note,
  account: Account,
  archive: Archive,
  recycle: Recycle,
};

interface Props {
  kind: IconKind;
  size?: number;
  style?: CSSProperties;
  className?: string;
}

export function TypeIcon({ kind, size = 20, style, className }: Props) {
  const Shape = shapes[kind];
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" style={style} className={className} aria-hidden="true">
      <Shape />
    </svg>
  );
}

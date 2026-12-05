import { useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, Copy, ExternalLink, Eye, EyeOff } from 'lucide-react';
import { copyText, getCredentials, openExternalUrl, str } from '../shared';
import type { TranslationKey } from '../i18n';
import type { StashRecord } from '../types';

interface Props {
  record: StashRecord;
  t: (key: TranslationKey) => string;
  onCopied: (text: string) => void;
  compact?: boolean;
  hideHeader?: boolean;
}

export function AccountCard({ record, t, onCopied, compact = false, hideHeader = false }: Props) {
  const [revealed, setRevealed] = useState<Record<number, boolean>>({});
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    setRevealed({});
    setExpanded(false);
  }, [record.id]);

  const credentials = getCredentials(record.payload);
  const shownCredentials = compact && !expanded ? credentials.slice(0, 2) : credentials;
  const url = str(record.payload, 'url');
  const site = str(record.payload, 'site') || record.title;

  const copy = async (value: string, label?: string, sensitive = false) => {
    if (!value) return;
    await copyText(value);
    onCopied(sensitive ? `${t('copied')}: ${label || t('password')}` : `${t('copied')}: ${value}`);
  };

  const openUrl = () => {
    if (!url) return;
    void openExternalUrl(url);
  };

  const hasAnyCred = credentials.some((c) => c.label || c.username || c.password || c.totp);
  if (compact && hideHeader && !hasAnyCred) return null;

  return (
    <div className={`account-card ${compact ? 'compact' : ''}`}>
      {!hideHeader && (
        <div className="account-card-head">
          <div>
            <div className="account-card-title">{site || t('untitled')}</div>
            {url && (
              <button type="button" className="account-url" onClick={(e) => { e.stopPropagation(); openUrl(); }}>
                {url}<ExternalLink size={11} />
              </button>
            )}
          </div>
          <span className="account-count">{credentials.length}</span>
        </div>
      )}
      <div className="account-card-body">
        {shownCredentials.map((cred, index) => (
          <div className="account-credential" key={index}>
            {cred.label && <div className="cred-label">{cred.label}</div>}
            <div className="cred-row">
              <span className="cred-value">{cred.username || '—'}</span>
              {cred.username && (
                <button type="button" title={t('copy')} onClick={(e) => { e.stopPropagation(); void copy(cred.username); }}>
                  <Copy size={13} />
                </button>
              )}
            </div>
            <div className="cred-row">
              <span className={`cred-value ${revealed[index] ? '' : 'masked'}`}>
                {cred.password ? (revealed[index] ? cred.password : '•'.repeat(Math.min(cred.password.length, 14))) : '—'}
              </span>
              {cred.password && (
                <>
                  <button type="button" title={revealed[index] ? t('hide') : t('show')}
                    onClick={(e) => { e.stopPropagation(); setRevealed({ ...revealed, [index]: !revealed[index] }); }}>
                    {revealed[index] ? <EyeOff size={13} /> : <Eye size={13} />}
                  </button>
                  <button type="button" title={t('copy')} onClick={(e) => { e.stopPropagation(); void copy(cred.password, t('password'), true); }}>
                    <Copy size={13} />
                  </button>
                </>
              )}
            </div>
            {cred.totp && (
              <div className="cred-row">
                <span className="cred-value masked">{cred.totp}</span>
                <button type="button" title={t('copy')} onClick={(e) => { e.stopPropagation(); void copy(cred.totp, 'TOTP', true); }}>
                  <Copy size={13} />
                </button>
              </div>
            )}
          </div>
        ))}
        {compact && credentials.length > 2 && (
          <button
            type="button"
            className="cred-expand"
            onClick={(e) => {
              e.stopPropagation();
              setExpanded((v) => !v);
            }}
          >
            {expanded ? (
              <><ChevronUp size={12} />{t('collapse')}</>
            ) : (
              <><ChevronDown size={12} />{t('showMoreCount')} ({credentials.length - 2})</>
            )}
          </button>
        )}
      </div>
    </div>
  );
}

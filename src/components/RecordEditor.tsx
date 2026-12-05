import { useCallback } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { arr, getCredentials, newCredential, str } from '../shared';
import { TagPicker } from './TagPicker';
import type { TranslationKey } from '../i18n';
import type { StashRecord } from '../types';

interface Props {
  record: StashRecord;
  t: (key: TranslationKey) => string;
  onPatch: (patch: Partial<StashRecord>) => void;
  onPayload: (patch: Record<string, unknown>) => void;
  mobile?: boolean;
}

export function RecordEditor({ record, t, onPatch, onPayload, mobile = false }: Props) {
  const noteText = useCallback(() => {
    const text = str(record.payload, 'text');
    return text || str(record.payload, 'html');
  }, [record.payload]);

  const credentials = getCredentials(record.payload);
  const setCredentials = (list: typeof credentials) => onPayload({
    credentials: list,
    username: '',
    password: '',
    totp: '',
  });

  return (
    <div className="record-editor">
      <div className="editor-head">
        <input
          className="editor-title"
          value={record.title}
          onChange={(e) => onPatch({ title: e.target.value })}
          placeholder={t('title')}
        />
        <TagPicker tags={record.tags} onChange={(tags) => onPatch({ tags })} t={t} mobile={mobile} />
      </div>

      {record.type === 'note' ? (
        <textarea
          className="plain-editor"
          value={noteText()}
          onChange={(e) => onPayload({ text: e.target.value, html: '' })}
          placeholder={t('notePlaceholder')}
          spellCheck={false}
        />
      ) : (
        <div className="account-form">
          <div className="form-section">
            <div className="form-section-title">{t('siteInfo')}</div>
            <div className="form-grid">
              <label className="full">
                <span>{t('site')}</span>
                <input value={str(record.payload, 'site')}
                  onChange={(e) => onPayload({ site: e.target.value })} />
              </label>
              <label className="full">
                <span>{t('url')}</span>
                <input value={str(record.payload, 'url')}
                  onChange={(e) => onPayload({ url: e.target.value })} />
              </label>
            </div>
          </div>

          <div className="form-section">
            <div className="form-section-title">{t('credentials')}</div>
            <div className="credential-editor-list">
              {credentials.map((cred, index) => (
                <div className="credential-editor" key={index}>
                  <div className="credential-editor-head">
                    <span>#{index + 1}</span>
                    <button type="button" className="icon-btn" title={t('delete')}
                      onClick={() => setCredentials(credentials.filter((_, i) => i !== index))}>
                      <Trash2 size={14} />
                    </button>
                  </div>
                  <div className="form-grid">
                    <label className="full">
                      <span>{t('credentialLabel')}</span>
                      <input value={cred.label} placeholder={t('credentialLabel')}
                        onChange={(e) => setCredentials(credentials.map((c, i) => i === index ? { ...c, label: e.target.value } : c))} />
                    </label>
                    <label>
                      <span>{t('username')}</span>
                      <input value={cred.username}
                        onChange={(e) => setCredentials(credentials.map((c, i) => i === index ? { ...c, username: e.target.value } : c))} />
                    </label>
                    <label>
                      <span>{t('password')}</span>
                      <input type="text" value={cred.password}
                        onChange={(e) => setCredentials(credentials.map((c, i) => i === index ? { ...c, password: e.target.value } : c))} />
                    </label>
                    <label className="full">
                      <span>{t('totp')}</span>
                      <input value={cred.totp}
                        onChange={(e) => setCredentials(credentials.map((c, i) => i === index ? { ...c, totp: e.target.value } : c))} />
                    </label>
                  </div>
                </div>
              ))}
              <button type="button" className="add-field" onClick={() => setCredentials([...credentials, newCredential()])}>
                <Plus size={14} /> {t('addCredential')}
              </button>
            </div>
          </div>

          <div className="form-section">
            <div className="form-section-title">{t('remark')}</div>
            <textarea rows={3} value={str(record.payload, 'remark')}
              onChange={(e) => onPayload({ remark: e.target.value })} placeholder={t('remark')} />
          </div>

          <div className="form-section">
            <div className="form-section-title">{t('customFields')}</div>
            <div className="custom-fields">
              {arr(record.payload, 'customFields').map((field, index) => (
                <div className="field-row" key={index}>
                  <input placeholder={t('fieldName')} value={field.name}
                    onChange={(e) => onPayload({
                      customFields: arr(record.payload, 'customFields').map((f, i) => i === index ? { ...f, name: e.target.value } : f),
                    })} />
                  <input placeholder={t('fieldValue')} value={field.value}
                    onChange={(e) => onPayload({
                      customFields: arr(record.payload, 'customFields').map((f, i) => i === index ? { ...f, value: e.target.value } : f),
                    })} />
                  <button type="button" className="icon-btn" title={t('delete')}
                    onClick={() => onPayload({
                      customFields: arr(record.payload, 'customFields').filter((_, i) => i !== index),
                    })}><Trash2 size={14} /></button>
                </div>
              ))}
              <button type="button" className="add-field" onClick={() => onPayload({
                customFields: [...arr(record.payload, 'customFields'), { name: '', value: '' }],
              })}><Plus size={14} /> {t('addField')}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

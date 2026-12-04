import { useEffect, useState } from 'react';
import { DesktopApp } from './desktop/DesktopApp';
import { MobileApp } from './mobile/MobileApp';
import { initialLang, initialTheme } from './shared';
import type { Lang, Theme } from './types';
import './App.css';

declare global {
  interface Window {
    __TAURI_PLATFORM__?: string;
  }
}

function detectMobile(): boolean {
  const forced = new URLSearchParams(window.location.search).get('platform');
  if (forced === 'mobile') return true;
  if (forced === 'desktop') return false;
  const platform = window.__TAURI_PLATFORM__;
  if (platform === 'android' || platform === 'ios') return true;
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

export default function App() {
  const [lang, setLang] = useState<Lang>(initialLang);
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [mobile] = useState(detectMobile);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('stashnote-lang', lang);
    localStorage.setItem('stashnote-theme', theme);
  }, [lang, theme]);

  return mobile
    ? <MobileApp lang={lang} theme={theme} onLang={setLang} onTheme={setTheme} />
    : <DesktopApp lang={lang} theme={theme} onLang={setLang} onTheme={setTheme} />;
}

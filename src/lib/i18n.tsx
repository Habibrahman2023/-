import React, { createContext, useContext, useEffect, useState } from 'react';

export type Language = 'bn' | 'en';

interface LanguageContextValue {
  lang: Language;
  setLang: (lang: Language) => void;
  isBn: boolean;
  bi: (bn: string, en: string) => string;
}

const LanguageContext = createContext<LanguageContextValue | null>(null);

const STORAGE_KEY = 'studio_ledger_lang';

export function LanguageProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<Language>(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved === 'en' || saved === 'bn') return saved;
    } catch {
      // Ignore storage access restrictions inside iframes
    }
    return 'bn';
  });

  useEffect(() => {
    document.documentElement.lang = lang;
    try {
      window.localStorage.setItem(STORAGE_KEY, lang);
    } catch {
      // Ignore storage write restrictions
    }
  }, [lang]);

  function setLang(next: Language) {
    setLangState(next);
  }

  function bi(bn: string, en: string): string {
    return lang === 'bn' ? bn : en;
  }

  return (
    <LanguageContext.Provider
      value={{
        lang,
        setLang,
        isBn: lang === 'bn',
        bi,
      }}
    >
      {children}
    </LanguageContext.Provider>
  );
}

export function useLanguage(): LanguageContextValue {
  const ctx = useContext(LanguageContext);
  if (!ctx) {
    throw new Error('useLanguage must be used within a LanguageProvider');
  }
  return ctx;
}

export function LanguageToggle() {
  const { lang, setLang } = useLanguage();

  return (
    <div
      role="group"
      aria-label="Language switcher"
      className="inline-flex items-center p-0.5 rounded-full border border-slate-200 dark:border-slate-700/80 bg-slate-100/90 dark:bg-[#161D2C] shrink-0 select-none"
    >
      <button
        type="button"
        onClick={() => setLang('bn')}
        aria-pressed={lang === 'bn'}
        className={`px-3 py-1 rounded-full text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
          lang === 'bn'
            ? 'bg-[#2563EB] text-white shadow-xs'
            : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
        }`}
      >
        বাংলা
      </button>
      <button
        type="button"
        onClick={() => setLang('en')}
        aria-pressed={lang === 'en'}
        className={`px-3 py-1 rounded-full text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
          lang === 'en'
            ? 'bg-[#2563EB] text-white shadow-xs'
            : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
        }`}
      >
        EN
      </button>
    </div>
  );
}

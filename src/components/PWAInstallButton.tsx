import React, { useState } from 'react';
import { Download, Share, X } from 'lucide-react';
import { useLanguage } from '../lib/i18n.tsx';
import { usePWAInstall } from '../lib/usePWA.ts';

export const PWAInstallButton: React.FC = () => {
  const { bi } = useLanguage();
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        title={bi('হোম স্ক্রিনে অ্যাপ ইনস্টল করুন', 'Install app to device')}
        className="inline-flex items-center gap-1.5 h-9 px-3 rounded-xl bg-[#5B52E5] hover:bg-[#4B42D1] text-white text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
      >
        <Download className="w-3.5 h-3.5 shrink-0" />
        <span className="hidden sm:inline">
          {bi('অ্যাপ ইনস্টল', 'Install App')}
        </span>
        <span className="sm:hidden">{bi('ইনস্টল', 'Install')}</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          title={bi('আইফোন/আইপ্যাডে ইনস্টল করুন', 'Install on iPhone / iPad')}
          className="inline-flex items-center gap-1.5 h-9 px-3 rounded-xl border border-indigo-200 dark:border-indigo-800/70 bg-indigo-50/70 dark:bg-indigo-950/40 text-[#5B52E5] dark:text-[#60A5FA] hover:bg-indigo-100/70 dark:hover:bg-indigo-950/70 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Download className="w-3.5 h-3.5 shrink-0" />
          <span>{bi('অ্যাপ ইনস্টল', 'Install')}</span>
        </button>

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 backdrop-blur-[1px] p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ios-install-title"
          >
            <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-[#131B2E] border border-slate-200 dark:border-slate-800 p-6 shadow-xl space-y-4">
              <div className="flex items-start justify-between gap-3">
                <h3
                  id="ios-install-title"
                  className="text-base font-bold text-slate-900 dark:text-white"
                >
                  {bi('iPhone / iPad-এ ইনস্টল করুন', 'Install on iPhone / iPad')}
                </h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label={bi('বন্ধ করুন', 'Close')}
                  className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <ol className="space-y-2.5 text-sm text-slate-600 dark:text-slate-300">
                <li className="flex items-start gap-2">
                  <span className="font-semibold text-[#5B52E5] dark:text-[#60A5FA]">
                    1.
                  </span>
                  <span>
                    {bi(
                      'Safari ব্রাউজারের নিচে থাকা Share বাটনে ট্যাপ করুন',
                      'Tap the Share button in the Safari toolbar'
                    )}{' '}
                    <Share className="inline w-3.5 h-3.5 text-[#5B52E5] dark:text-[#60A5FA]" />
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="font-semibold text-[#5B52E5] dark:text-[#60A5FA]">
                    2.
                  </span>
                  <span>
                    {bi(
                      'নিচে স্ক্রল করে "Add to Home Screen" সিলেক্ট করুন।',
                      'Scroll down and tap "Add to Home Screen".'
                    )}
                  </span>
                </li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-sm font-medium text-slate-800 dark:text-slate-100 transition-colors cursor-pointer"
              >
                {bi('বুঝেছি', 'Got it')}
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};

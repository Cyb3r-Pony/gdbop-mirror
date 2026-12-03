        import React, { useState, useEffect } from 'react';
        import { createRoot } from 'react-dom/client';
        import { ArrowLeft, Globe } from 'lucide-react';
        import { ReportSection } from './report-form.jsx';
        import { REPORT_ENABLED } from './report-config.js';

        // Page shell in the look of gdbop.bg: top bar, header with the emblem, footer.
        const TRANSLATIONS = {
            bg: {
                ministry: 'Министерство на вътрешните работи',
                short: 'ГДБОП',
                full: 'Главна дирекция „Борба с организираната престъпност“',
                backHome: 'Към gdbop.bg',
                emergency: 'Спешни случаи: 112',
                unavailable: 'Формата за сигнали временно не е достъпна.',
                rights: 'ГДБОП — Министерство на вътрешните работи. Всички права запазени.',
                logoAlt: 'Емблема на ГДБОП',
            },
            en: {
                ministry: 'Ministry of Interior',
                short: 'GDCOC',
                full: 'Chief Directorate Combating Organised Crime',
                backHome: 'Back to gdbop.bg',
                emergency: 'Emergencies: 112',
                unavailable: 'The report form is temporarily unavailable.',
                rights: 'GDCOC — Ministry of Interior. All rights reserved.',
                logoAlt: 'GDCOC emblem',
            },
        };

        const App = () => {
            const [lang, setLang] = useState('bg');
            const t = TRANSLATIONS[lang];

            useEffect(() => { document.documentElement.lang = lang; }, [lang]);

            return (
                <>
                    <div className="bg-gdbop-navy text-xs text-slate-200 border-b border-white/5">
                        <div className="max-w-6xl mx-auto px-4 py-2 flex items-center justify-between gap-4">
                            <span><span className="flag mr-2" aria-hidden="true"></span>{t.ministry}</span>
                            <span className="font-semibold text-gdbop-blue">{t.emergency}</span>
                        </div>
                    </div>

                    <header className="sticky top-0 z-40 bg-slate-950/90 backdrop-blur-md border-b border-white/10">
                        <div className="max-w-6xl mx-auto px-4 py-2.5 flex items-center justify-between gap-4">
                            <a href="https://gdbop.bg/" className="flex items-center gap-3 min-w-0">
                                <img
                                    src={lang === 'en' ? 'images/gdbop-logo-en.png' : 'images/gdbop-logo-bg.png'}
                                    alt={t.logoAlt}
                                    className="h-12 w-12 shrink-0 drop-shadow"
                                />
                                <span className="leading-tight min-w-0">
                                    <span className="block text-xl font-bold text-white tracking-wide">{t.short}</span>
                                    <span className="hidden sm:block text-xs text-slate-200 truncate">{t.full}</span>
                                </span>
                            </a>
                            <div className="flex items-center gap-2 shrink-0">
                                <a
                                    href="https://gdbop.bg/"
                                    className="hidden md:inline-flex items-center gap-2 px-4 py-2 rounded-full border border-white/15 text-sm text-slate-200 hover:text-gdbop-blue hover:border-gdbop-blue transition-colors"
                                >
                                    <ArrowLeft size={16} /> {t.backHome}
                                </a>
                                <button
                                    onClick={() => setLang(lang === 'bg' ? 'en' : 'bg')}
                                    className="inline-flex items-center gap-2 px-3 py-2 rounded-full border border-gdbop-blue/60 text-gdbop-blue hover:bg-gdbop-blue hover:text-slate-950 transition-colors"
                                >
                                    <Globe size={14} />
                                    <span className="font-bold text-xs uppercase tracking-wider">{lang === 'bg' ? 'EN' : 'BG'}</span>
                                </button>
                            </div>
                        </div>
                    </header>

                    <main className="flex-grow">
                        {REPORT_ENABLED ? (
                            <ReportSection lang={lang} />
                        ) : (
                            <p className="text-center text-slate-200 py-32 px-4">{t.unavailable}</p>
                        )}
                    </main>

                    <footer className="relative z-10 bg-slate-950 border-t border-gdbop-blue/30">
                        <div className="max-w-6xl mx-auto px-4 py-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-300">
                            <span className="flex items-center gap-3">
                                <img src="images/gdbop-logo-bg.png" alt="" className="h-8 w-8" />
                                {t.full}
                            </span>
                            <span>© {new Date().getFullYear()} {t.rights}</span>
                        </div>
                    </footer>
                </>
            );
        };

        createRoot(document.getElementById('root')).render(<App />);

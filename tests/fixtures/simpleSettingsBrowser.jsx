// Mounts the real Simple Mode settings component with the real stylesheets so a
// browser can check what the PIT cleanup left behind: the categories that are
// still offered, that no deleted shell wording survives, that no section is an
// empty frame, and that nothing overflows at phone width. The desktop host here
// is fully capable on purpose: with a capable host no control on these pages
// may still read "Unavailable".
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/design-system/tokens.generated.css';
import '../../src/design-system/theme-tokens.css';
import '../../src/design-system/components.generated.css';
import '../../src/design-system/patterns/simple-mode.css';
import '../../src/features/simple-mode/simpleUpgrade.css';
import SimpleSettings, { simpleSettingsPageInfo } from '../../src/features/simple-mode/SimpleSettings.jsx';
import { simpleSettingsText } from '../../src/features/simple-mode/simpleSettingsText.js';

const params = new URLSearchParams(location.search);
const theme = params.get('theme') || 'dark';
const lang = params.get('lang') || 'en';
const initialPage = params.get('page') || 'home';

// Sections this change deleted. The check asserts none of their headings can be
// found on screen, whatever the wording becomes in any language.
const REMOVED_SECTIONS = [
  'primary_startup_session_title',
  'voice_activation_title', 'assistant_reply_style_title', 'voice_basic_tone_title',
  'voice_tts_playback_title', 'windows_voice_title', 'voice_hotkey_title',
  'remote_title', 'remote_telegram_title', 'remote_whatsapp_preview',
  'user_location_title', 'enrol_title', 'help_title',
  'debug_runtime_recovery_title', 'debug_ai_title', 'debug_local_ai_title',
  'debug_settings_api_title', 'debug_remote_title', 'debug_assistant_forget_title',
];

// Categories that must still be offered on the settings home grid.
const EXPECTED_CATEGORIES = [
  'settings_assistant_configuration', 'settings_captions', 'settings_autonomy_risk',
  'privacy_title', 'settings_personal', 'settings_browser',
  'debug_menu_title', 'settings_help_device',
];

const copy = simpleSettingsText(lang);

// A host that can do everything these pages can ask for.
const desktop = {
  platform: 'win32',
  preferences: { notifications: true, keepRunning: true },
  browser: {
    available: true, opened: true, locked: false, tabCount: 1,
    agentControlConfigured: true, agentControlActive: false,
    bridgeRunning: true, descriptorPublished: true,
  },
  worker: { configured: true, validationReason: '' },
  hardware: { name: 'Workstation', cpu: 'CPU', memory: '32 GB', graphics: 'GPU' },
  system: { os: 'Windows 11', architecture: 'x64', uptime: '1 h' },
  components: { status: 'ready' },
  version: '9.9.9',
};

const commands = [{ name: 'model' }, { name: 'agents' }, { name: 'voice' }, { name: 'call' }];
const noop = () => {};

function App() {
  const [page, setPage] = useState(initialPage);
  const info = simpleSettingsPageInfo(lang, page);
  return (
    <div className={'simple-mode simple-theme-' + theme}>
      <div className="simple-workspace">
        <div className="simple-settings-scrim">
          <section className="simple-settings-panel" role="dialog" aria-modal="true" aria-label={info.title}>
            <header className="simple-settings-header">
              {page === 'home' ? null : (
                <button type="button" className="simple-settings-back" aria-label="Back"
                  onClick={() => setPage('home')}>←</button>
              )}
              <div className="simple-settings-title">
                <h2>{info.title}</h2>
                <p>{info.summary}</p>
              </div>
            </header>
            <div className="simple-settings-body">
              <SimpleSettings
                locale={lang}
                page={page}
                onPageChange={setPage}
                busy={false}
                native
                desktop={desktop}
                browserUnavailableReason=""
                connectionLabel="Local"
                connections={[]}
                activeConnection={null}
                agentId="may"
                commands={commands}
                onRunCommand={noop}
                onOpenBrowser={noop}
                onDesktopPreference={noop}
                onDesktopAction={noop}
                onRefreshDesktop={noop}
                theme={theme}
                onThemeChange={noop}
                language={lang}
                onLanguageChange={noop}
                debugVisible
                onDebugVisibleChange={noop}
                confirmAction={null}
                onConfirmAction={noop}
              />
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);

window.fixture = {
  ready: true,
  theme,
  lang,
  page: initialPage,
  removed: REMOVED_SECTIONS.map(key => copy.t(key)),
  expectedCategories: EXPECTED_CATEGORIES.map(key => copy.t(key)),
  // The wording a home entry and its page header share, plus the lede the
  // page shows. A check can then compare what the person is promised on the
  // entry with what the page actually offers, in every published language.
  guidance: {
    personalTitle: copy.t('settings_personal'),
    personalSummary: copy.t('settings_personal_combined_note'),
    debugTitle: copy.t('debug_menu_title'),
    debugSummary: copy.t('debug_menu_note_herv3'),
    debugIntro: copy.t('debug_intro_herv3'),
    helpTitle: copy.t('settings_help_device'),
    helpSummary: copy.t('settings_help_herv3_note'),
    helpIntro: copy.t('help_herv3_intro'),
    assistantTitle: copy.t('settings_assistant_configuration'),
  },
  // Pages whose sections are fed by a HASHI instance: the check only looks for
  // leaked copy and overflow there, because their bodies depend on data.
  dataPages: ['autonomy-risk', 'privacy'],
};

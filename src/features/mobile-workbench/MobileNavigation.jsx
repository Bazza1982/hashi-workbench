import { MOBILE_TABS } from './mobileLayoutPolicy.js';

// Navigation glyphs are local SVG, not agent avatars, assets or a new icon dependency.
function TabIcon({ tab }) {
  const paths = {
    chats: <path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H8l-5 3V6a2 2 0 0 1 2-2Z" />,
    canvas: <><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M8 8h8M8 12h5M8 16h8" /></>,
    console: <><rect x="2" y="4" width="20" height="16" rx="2" /><path d="m6 9 3 3-3 3m7 0h5" /></>,
    settings: <><path d="M4 7h16M4 17h16" /><circle cx="9" cy="7" r="3" /><circle cx="15" cy="17" r="3" /></>,
  };
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[tab]}</svg>;
}

export default function MobileNavigation({ mode = 'compact', route, onNavigate, text, hubPortalUrl = '', hubPortalLabel = '' }) {
  const activeTab = ['workspace', 'fileshare'].includes(route.tab) ? 'settings' : route.tab;
  return (
    <nav
      className={['adaptive-navigation', mode === 'regular' ? 'regular-navigation' : 'mobile-bottom-nav', hubPortalUrl ? 'has-hub-link' : ''].filter(Boolean).join(' ')}
      aria-label={text.navigation}
    >
      {MOBILE_TABS.map((tab) => (
        <button
          key={tab}
          type="button"
          data-ui-variant="quiet"
          aria-current={activeTab === tab ? 'page' : undefined}
          onClick={() => onNavigate({ tab })}
        >
          <TabIcon tab={tab} />
          <span>{text[tab]}</span>
        </button>
      ))}
      {hubPortalUrl ? (
        <a
          className="adaptive-navigation-hub"
          data-testid="return-to-hub-mobile"
          href={hubPortalUrl}
          rel="noreferrer"
        ><span aria-hidden="true">← </span>{hubPortalLabel}</a>
      ) : null}
    </nav>
  );
}

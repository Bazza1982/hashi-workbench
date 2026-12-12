import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/styles.css';
import SupervisionMode from '../../src/features/supervision/SupervisionMode.jsx';

const root = createRoot(document.getElementById('root'));

window.__exited = false;
window.__mount = (instance) => {
  // App.jsx mounts the theme on its own root element (`app theme-${theme}`), and the
  // design tokens are scoped to `.app.theme-*` — so the fixture has to wrap the panel
  // the same way instead of putting the class on <html>.
  root.render(
    <div className="app theme-teams">
      <SupervisionMode
        instance={instance}
        language="zh-CN"
        locale="zh-CN"
        onExit={() => { window.__exited = true; }}
      />
    </div>,
  );
};

window.__mount(window.__initialInstance || 'A');

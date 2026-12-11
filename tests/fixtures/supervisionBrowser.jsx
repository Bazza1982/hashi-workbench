import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/styles.css';
import SupervisionMode from '../../src/features/supervision/SupervisionMode.jsx';

const root = createRoot(document.getElementById('root'));

window.__exited = false;
window.__mount = (instance) => {
  root.render(
    <SupervisionMode
      instance={instance}
      language="zh-CN"
      locale="zh-CN"
      onExit={() => { window.__exited = true; }}
    />,
  );
};

window.__mount(window.__initialInstance || 'A');

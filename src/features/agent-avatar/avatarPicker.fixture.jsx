import { createRoot } from 'react-dom/client';
import '../../design-system/theme-tokens.css';
import '../../design-system/patterns/agent-registry.css';
import AvatarControls from './AvatarControls.jsx';

createRoot(document.getElementById('root')).render(
  <AvatarControls
    agent={{ id: 'alpha', name: 'Alpha' }}
    connectionId="connection-a"
    connectionScope="https://workbench.example"
    presentation="dialog"
    openRequest={1}
  />
);

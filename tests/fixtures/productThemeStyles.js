// The stylesheet list of the product entry, in the product entry's order.
//
// A fixture that mounts one panel bundles only the CSS that panel imports, so
// `--ui-surface-app`, `--ui-text-primary` and `--ui-accent` resolved to nothing
// and every surface fell back to the same hard-coded colour in all three
// themes. Loading the same sheets src/main.jsx loads - design system first, then
// the component sheets each fixture already imports - paints the fixture with
// the cascade a person actually sees. src/designSystemContract.test.js fails if
// this list drifts from src/main.jsx.
import '@xyflow/react/dist/base.css';
import '../../src/design-system/tokens.generated.css';
import '../../src/design-system/theme-tokens.css';
import '../../src/styles.css';
import '../../src/design-system/components.generated.css';
import '../../src/design-system/patterns/workbench-header.css';
import '../../src/design-system/patterns/hashi-connection-transition.css';
import '../../src/design-system/patterns/agent-registry.css';
import '../../src/design-system/patterns/panel-grid.css';
import '../../src/design-system/patterns/chat-panel.css';
import '../../src/design-system/patterns/chat-mode.css';
import '../../src/design-system/patterns/simple-mode.css';
import '../../src/design-system/patterns/operational-footer.css';
import '../../src/design-system/patterns/canvas-mode.css';
import '../../src/design-system/patterns/minato-mode.css';
import '../../src/design-system/patterns/blackboard-mode.css';
import '../../src/design-system/patterns/minato-modules.css';
import '../../src/design-system/patterns/mobile-workbench.css';
import '../../src/design-system/patterns/adaptive-workbench.css';
import '../../src/design-system/patterns/experience-feedback.css';
import '../../src/features/command-menu/command-menu.css';
import '../../src/features/command-menu/command-panel.css';
import '../../src/features/chat-search/chat-search.css';
import '../../src/features/offline-read/offline-read.css';
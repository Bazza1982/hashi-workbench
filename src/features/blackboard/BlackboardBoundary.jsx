import React from 'react';
import { isChunkLoadError } from './staleChunkRecovery.js';

// A Blackboard is Agent-authored content; it must never be able to take the
// whole Workbench down with it. The mode renders behind its own boundary so a
// render/effect failure drops to a small recovery card that can leave the mode.
export default class BlackboardBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { failed: false, message: '' };
    this.reset = this.reset.bind(this);
  }

  static getDerivedStateFromError(error) {
    return { failed: true, message: String((error && error.message) || error || 'unknown error') };
  }

  componentDidCatch(error, info) {
    // Remember the original error object: the stringified state message loses
    // error.name (ChunkLoadError) and exact wording, which the chunk check
    // below needs.
    this.lastError = error;
    // Kept on the console: the Workbench observability hook already records
    // console output, and a thrown boundary must not silently vanish.
    if (typeof console !== 'undefined') {
      console.error('[blackboard] mode crashed', error, info && info.componentStack);
    }
  }

  reset() {
    // A dynamic chunk that no longer exists (stale tab after an update) has a
    // rejected React.lazy promise cached forever; resetting React state can
    // never clear it, so the only honest recovery is a real page reload.
    if (isChunkLoadError(this.lastError)) {
      (this.props.reload ?? (() => window.location.reload()))();
      return;
    }
    this.setState({ failed: false, message: '' });
    this.props.onReset?.();
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const { text = {}, onExit } = this.props;
    return (
      <main className="blackboard-mode blackboard-fallback" data-blackboard-crashed="true">
        <h1>{text.errorTitle || 'Blackboard unavailable'}</h1>
        <p>{this.state.message}</p>
        <div className="blackboard-fallback-actions">
          <button type="button" data-ui-variant="quiet" onClick={this.reset}>{text.reload || 'Reload'}</button>
          {onExit ? <button type="button" data-ui-variant="quiet" onClick={onExit}>{text.back || 'Back to chat'}</button> : null}
        </div>
      </main>
    );
  }
}

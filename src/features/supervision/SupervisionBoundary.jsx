import React from 'react';

import { getSupervisionText } from './supervisionText.js';

// Supervision is a top-level surface loaded on demand. A render error inside it
// must not reach the rest of the Workbench, and it must not be swallowed either:
// the person gets the error and a way back.
export default class SupervisionBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { failed: false, detail: '' };
    this.reset = this.reset.bind(this);
  }

  static getDerivedStateFromError(error) {
    return { failed: true, detail: (error && error.message) || 'render_failed' };
  }

  reset() {
    this.setState({ failed: false, detail: '' });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const text = getSupervisionText(this.props.language || 'en');
    const onExit = this.props.onExit;
    return (
      <main className="supervision-mode" data-supervision-state="crashed" data-supervision-boundary="1">
        <div className="supervision-head">
          <h1 className="supervision-title">{text.title}</h1>
          {onExit ? <button type="button" className="supervision-exit" onClick={onExit}>{text.back}</button> : null}
        </div>
        <div className="supervision-error">
          <strong>{text.errorTitle}</strong>
          <p>{text.errorBody}</p>
          <div><code>{this.state.detail}</code></div>
          <div><button type="button" className="supervision-exit" onClick={this.reset}>{text.reload}</button></div>
        </div>
      </main>
    );
  }
}

import { Component } from 'react';

// A lazily imported preview can fail to load: the chunk request answers 503, the
// connection drops, a deploy swaps the hashed file. React then unmounts the
// whole attachment viewer and the download button goes with it. Catch it at the
// preview and report a failure upward so the viewer keeps its toolbar and falls
// back to the download view.
export default class ChunkBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch() {
    if (typeof this.props.onFailure === 'function') {
      this.props.onFailure(this.props.code || 'office_parse_failed');
    }
  }

  componentDidUpdate(previous) {
    if (previous.resetKey !== this.props.resetKey && this.state.failed) this.setState({ failed: false });
  }

  render() {
    if (this.state.failed) return null;
    return this.props.children;
  }
}

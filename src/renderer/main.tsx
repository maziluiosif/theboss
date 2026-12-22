import '@xterm/xterm/css/xterm.css';
import './styles.css';
import { Component, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { start } from './store';

/** Without it, one component that fails would leave an empty window. */
class Guard extends Component<{ children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {};

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="crash">
        <h1>Something broke in the window</h1>
        <p>Your sessions are saved, and agents keep working in the background.</p>
        <pre>{this.state.error.message}</pre>
        <button className="small primary" onClick={() => location.reload()}>Reload</button>
      </div>
    );
  }
}

void start().then(() => createRoot(document.getElementById('root')!).render(<Guard><App /></Guard>));

import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import { AppGate } from './components/AppGate.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { installGlobalButtonSounds } from './services/soundEngine.ts';
import './index.css';

installGlobalButtonSounds();
registerSW({ immediate: true });

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <ErrorBoundary scopeLabel="app">
      <AppGate>
        <App />
      </AppGate>
    </ErrorBoundary>
  );
}

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
import './styles/base.css';
import './styles/components.css';
import { AppStateProvider } from './lib/store';
import { AppRouter } from './app/Router';

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('Root element #root not found');

createRoot(rootEl).render(
  <StrictMode>
    <AppStateProvider>
      <AppRouter />
    </AppStateProvider>
  </StrictMode>,
);

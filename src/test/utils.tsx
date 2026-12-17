import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AppStateProvider } from '../lib/store';
import { AppRoutes } from '../app/Router';

export function renderApp(initialPath = '/') {
  const result = render(
    <AppStateProvider>
      <MemoryRouter initialEntries={[initialPath]}>
        <AppRoutes />
      </MemoryRouter>
    </AppStateProvider>,
  );
  return result;
}

/** Clear browser-local preview storage before a test when testing fresh state. */
export function clearPreviewStorage() {
  try {
    window.localStorage.clear();
  } catch {
    /* ignore */
  }
}

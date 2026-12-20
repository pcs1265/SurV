import { createRoot } from 'react-dom/client';
import { App } from './App';
import { AppErrorBoundary } from './AppErrorBoundary';
import { shouldRegisterServiceWorker } from './platform';

const root = document.getElementById('root');
if (!root) throw new Error('Missing application root');
createRoot(root).render(<AppErrorBoundary><App /></AppErrorBoundary>);

if (shouldRegisterServiceWorker(import.meta.env.PROD, import.meta.env.MODE, 'serviceWorker' in navigator)) {
  navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, { updateViaCache: 'none' }).catch(error => {
    console.warn('Service worker registration failed', error);
  });
}

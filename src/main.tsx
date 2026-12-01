import { createRoot } from 'react-dom/client';
import { App } from './App';
import '../style.css';

const root = document.getElementById('root');
if (!root) throw new Error('Missing application root');
createRoot(root).render(<App />);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, { updateViaCache: 'none' }).catch(error => {
    console.warn('Service worker registration failed', error);
  });
}

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import PwaControls from './features/pwa/PwaControls';
import { AppCrashBoundary } from './features/system/SystemScreens';
import './index.css';

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  let applyingUpdate = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (applyingUpdate) window.location.reload();
  });
  navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then((registration) => {
    const reportWaitingWorker = () => {
      if (!registration.waiting) return;
      const detail = { applyUpdate: () => {
        applyingUpdate = true;
        registration.waiting?.postMessage({ type: 'SKIP_WAITING' });
      } };
      window.dispatchEvent(new CustomEvent('uktech:pwa-update-ready', { detail }));
    };
    if (registration.waiting) window.setTimeout(reportWaitingWorker, 0);
    registration.addEventListener('updatefound', () => {
      const installing = registration.installing;
      installing?.addEventListener('statechange', () => {
        if (installing.state === 'installed' && navigator.serviceWorker.controller) reportWaitingWorker();
      });
    });
  }).catch(() => {
    // The web app remains usable if service-worker setup is unavailable.
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppCrashBoundary><App /><PwaControls /></AppCrashBoundary>
  </StrictMode>,
);

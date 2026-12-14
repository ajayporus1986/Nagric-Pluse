/** Citizen web app entry: error reporting, offline shell (service worker), mount. */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { installGlobalErrorHandlers } from '../logger';
import { CitizenApp } from './CitizenApp';
import '../styles.css';
import './citizen.css';

installGlobalErrorHandlers();
const root = document.getElementById('root');
if (!root) throw new Error('root element missing');
createRoot(root).render(
  <StrictMode>
    <CitizenApp />
  </StrictMode>
);

// Offline shell only: the service worker caches /citizen/ app shell files, never API responses.
if ('serviceWorker' in navigator && location.pathname.startsWith('/citizen') && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('/citizen/sw.js', { scope: '/citizen/' }).catch(() => undefined);
}

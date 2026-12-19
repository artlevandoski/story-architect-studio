import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import iconUrl from '../../brand/icon.png';
import './styles.css';
import { installLeaveGuard } from './device';
import { initDeviceStorage } from './offline/engine';

initDeviceStorage();
installLeaveGuard();

// The service worker keeps the app itself (never studio data) available offline.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => undefined); });
}

const link = document.createElement('link');
link.rel = 'icon';
link.href = iconUrl;
document.head.appendChild(link);
const touch = document.createElement('link');
touch.rel = 'apple-touch-icon';
touch.href = iconUrl;
document.head.appendChild(touch);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

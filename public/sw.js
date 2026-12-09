// Service worker for the installable app. It does not cache anything yet, so the app always
// loads the newest version and live data. Push notifications for new orders will go here later.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()))
self.addEventListener('fetch', () => {})

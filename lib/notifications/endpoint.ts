/**
 * Push отправляем только в настоящие сервисы уведомлений браузеров: адрес подписки приходит
 * с клиента, и без этой проверки сервер можно было бы заставить стучаться куда угодно.
 */
const PUSH_HOSTS = [
  "fcm.googleapis.com", // Chrome, Edge на Android, большинство Chromium
  "android.googleapis.com",
  "push.services.mozilla.com", // Firefox
  "push.apple.com", // Safari, iOS
  "notify.windows.com", // Edge на Windows
];

export function isPushEndpoint(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    if (u.protocol !== "https:" || u.port !== "" || u.username || u.password) return false;
    return PUSH_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

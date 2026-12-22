import { describe, expect, it } from "vitest";
import { isPushEndpoint } from "./endpoint";

describe("адрес push-подписки", () => {
  it("принимаются сервисы уведомлений браузеров", () => {
    for (const url of [
      "https://fcm.googleapis.com/fcm/send/abc",
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://web.push.apple.com/abc",
      "https://wns2-by3p.notify.windows.com/w/?token=abc",
    ]) {
      expect(isPushEndpoint(url), url).toBe(true);
    }
  });

  it("всё остальное — нет: сервер не должен стучаться по чужому адресу", () => {
    for (const url of [
      "http://fcm.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com:8443/abc",
      "https://user@fcm.googleapis.com/abc",
      "https://fcm.googleapis.com.example.com/abc",
      "https://evilpush.apple.com.example.org/abc",
      "https://169.254.169.254/latest",
      "https://localhost/abc",
      "не адрес",
    ]) {
      expect(isPushEndpoint(url), url).toBe(false);
    }
  });
});

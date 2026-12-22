"use client";

import { useCallback, useSyncExternalStore } from "react";

const EVENT = "status-stored-text";

function subscribe(cb: () => void) {
  window.addEventListener("storage", cb);
  window.addEventListener(EVENT, cb);
  return () => {
    window.removeEventListener("storage", cb);
    window.removeEventListener(EVENT, cb);
  };
}

// если хранилище недоступно (приватный режим), текст живёт хотя бы в памяти вкладки
const memory = new Map<string, string>();

function read(key: string): string {
  try {
    return window.localStorage.getItem(key) ?? "";
  } catch {
    return memory.get(key) ?? "";
  }
}

/**
 * Текст, который переживает переход на другую вкладку и перезагрузку (например, надиктованный отчёт).
 * На сервере и при первой отрисовке пустой.
 */
export function useStoredText(key: string): [string, (next: string | ((prev: string) => string)) => void] {
  const value = useSyncExternalStore(
    subscribe,
    () => read(key),
    () => "",
  );
  const set = useCallback(
    (next: string | ((prev: string) => string)) => {
      const v = typeof next === "function" ? next(read(key)) : next;
      memory.set(key, v);
      try {
        if (v) window.localStorage.setItem(key, v);
        else window.localStorage.removeItem(key);
      } catch {
        // остаётся в памяти
      }
      window.dispatchEvent(new Event(EVENT));
    },
    [key],
  );
  return [value, set];
}

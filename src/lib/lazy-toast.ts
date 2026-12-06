import type { ReactNode } from "react";
import type { ExternalToast } from "sonner";

type ToastMethod = "success" | "info" | "warning" | "error" | "message";
type ToastMessage = string | ReactNode | (() => ReactNode);
type ToastListener = () => void;

let loadPromise: Promise<typeof import("sonner")> | null = null;
let requested = false;
const listeners = new Set<ToastListener>();

function requestToaster() {
  if (requested) return;
  requested = true;
  for (const listener of listeners) listener();
}

function loadToast() {
  loadPromise ??= import("sonner");
  return loadPromise;
}

function dispatch(method: ToastMethod, message: ToastMessage, data?: ExternalToast) {
  requestToaster();
  const args: [ToastMessage, ExternalToast?] = data === undefined ? [message] : [message, data];
  void loadToast()
    .then(({ toast }) => {
      const notify = toast[method] as (message: ToastMessage, data?: ExternalToast) => unknown;
      notify(...args);
    })
    .catch(() => undefined);
}

export function subscribeToaster(listener: ToastListener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getToasterRequested() {
  return requested;
}

export const toast = {
  success(message: ToastMessage, data?: ExternalToast) {
    dispatch("success", message, data);
  },
  info(message: ToastMessage, data?: ExternalToast) {
    dispatch("info", message, data);
  },
  warning(message: ToastMessage, data?: ExternalToast) {
    dispatch("warning", message, data);
  },
  error(message: ToastMessage, data?: ExternalToast) {
    dispatch("error", message, data);
  },
  message(message: ToastMessage, data?: ExternalToast) {
    dispatch("message", message, data);
  },
};

import { toast } from "./lazy-toast.ts";

/** Clipboard can be missing in a frame or reject after a permissions prompt. */
export async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export async function copyWithNotice(text: string, message: string): Promise<boolean> {
  const ok = await writeClipboard(text);
  if (ok) toast.success(message);
  else toast.error("Couldn’t copy. Check clipboard permission and try again.");
  return ok;
}

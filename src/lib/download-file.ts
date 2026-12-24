/** Trigger a client-side text/JSON/XML/CSV file save via Blob URL. */
export function downloadTextFile(content: string, filename: string, mimeType = "text/plain;charset=utf-8"): void {
  const blob = new Blob([content], { type: mimeType });
  downloadBlobFile(blob, filename);
}

/** Trigger a client-side binary Blob / Uint8Array file save via Blob URL. */
export function downloadBlobFile(blobOrBytes: Blob | Uint8Array, filename: string, mimeType = "application/octet-stream"): void {
  const blob =
    blobOrBytes instanceof Blob
      ? blobOrBytes
      : new Blob([blobOrBytes as BlobPart], { type: mimeType });
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.style.display = "none";
  a.href = blobUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
}

import { useId, useRef, type ReactElement } from "react";
import { Slot } from "@radix-ui/react-slot";
import { Button } from "./button";

/** A native modal keeps focus and Escape inside the confirmation, even in a header menu. */
export function ConfirmAction({ question, onConfirm, children }: {
  question: string;
  onConfirm: () => void;
  children: ReactElement;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  return (
    <>
      <Slot onClick={() => dialog.current?.showModal()} aria-haspopup="dialog">{children}</Slot>
      <dialog
        ref={dialog}
        aria-labelledby={title}
        onKeyDown={(event) => event.stopPropagation()}
        className="m-auto w-[min(92vw,24rem)] rounded-xl border border-border bg-surface p-5 text-fg backdrop:bg-black/60"
      >
        <h2 id={title} className="text-sm font-medium whitespace-normal break-words">{question}</h2>
        <div className="mt-4 flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => dialog.current?.close()}>Cancel</Button>
          <Button type="button" variant="destructive" onClick={() => {
            dialog.current?.close();
            onConfirm();
          }}>Delete</Button>
        </div>
      </dialog>
    </>
  );
}

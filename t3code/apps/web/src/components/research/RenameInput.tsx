import { useGT } from "gt-react";
import { useRef, type KeyboardEvent } from "react";

export function RenameInput({
  title,
  onDone,
}: {
  readonly title: string;
  /** The new title, or null when the rename was given up. */
  readonly onDone: (title: string | null) => void;
}) {
  const gt = useGT();
  // Enter and Escape blur the input as it unmounts; that blur must not commit again.
  const done = useRef(false);
  const finish = (next: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(next);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") finish(event.currentTarget.value);
    else if (event.key === "Escape") finish(null);
  };
  return (
    <input
      autoFocus
      defaultValue={title}
      dir="auto"
      aria-label={gt`Research title`}
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={onKeyDown}
      onBlur={(event) => finish(event.currentTarget.value)}
      className="h-7 w-full min-w-0 rounded-sm bg-card px-1.5 text-sm font-medium text-card-foreground outline-none ring-1 ring-inset ring-input focus:ring-foreground"
    />
  );
}

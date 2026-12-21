"use client";

import { useRef, useState } from "react";
import { ArrowUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

type PromptInputProps = {
  placeholder: string;
  onSubmit: (prompt: string) => Promise<void>;
  disabled?: boolean;
  className?: string;
};

export function PromptInput({
  placeholder,
  onSubmit,
  disabled = false,
  className,
}: PromptInputProps) {
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);
  const prompt = text.trim();

  async function send() {
    if (!prompt || disabled || submitting.current) return;
    submitting.current = true;
    setPending(true);
    try {
      await onSubmit(prompt);
      setText("");
    } catch {
      // The parent displays the error. Keep the draft for retry.
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  return (
    <form
      className={cn(
        "flex h-[170px] w-full flex-col gap-2 rounded-[24px] border border-input bg-background p-4 shadow-[0_4px_16px_#161a310d] transition-shadow focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/15",
        className,
      )}
      aria-busy={pending}
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <Textarea
        aria-label={placeholder}
        placeholder={placeholder}
        value={text}
        readOnly={pending}
        disabled={disabled && !pending}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (
            event.key !== "Enter" ||
            event.shiftKey ||
            event.nativeEvent.isComposing ||
            event.nativeEvent.keyCode === 229
          )
            return;
          event.preventDefault();
          if (!event.repeat) event.currentTarget.form?.requestSubmit();
        }}
        className="min-h-0 flex-1 resize-none rounded-none border-0 px-1 py-0 text-base leading-relaxed shadow-none focus-visible:ring-0 md:text-xl"
      />
      <Button
        type="submit"
        size="icon"
        className="size-11 self-end rounded-xl disabled:opacity-75"
        aria-label={pending ? "发送中" : "发送"}
        disabled={disabled || pending || !prompt}
      >
        <ArrowUp className="size-6" aria-hidden="true" />
      </Button>
    </form>
  );
}

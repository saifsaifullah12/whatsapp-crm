
import { ExternalLink, List, Reply } from "lucide-react";
import { cn } from "@/lib/utils";
import type { InteractiveMessagePayload } from "@/lib/whatsapp/interactive";

/**
 * WhatsApp-style read-only render of an interactive message. Used both
 * in the builder's live preview and by the inbox message bubble so a
 * sent buttons/list message shows the same way it does on the phone.
 *
 * Purely presentational — the buttons/rows are not clickable here (the
 * customer taps them on their own device). Kept namespace-free so it can
 * be dropped into the composer, the automation builder, and the
 * quick-replies manager without namespace coupling: the three fallback
 * labels shown for empty fields default to plain English, and a host
 * that has a translator can pass its own via `labels`.
 */
export interface InteractivePreviewLabels {
  /** Shown in place of an empty body. */
  body?: string;
  /** Shown in place of an untitled reply button. */
  button?: string;
  /** Shown in place of an empty list button label. */
  menu?: string;
}

export function InteractivePreview({
  payload,
  className,
  labels,
}: {
  payload: InteractiveMessagePayload;
  className?: string;
  labels?: InteractivePreviewLabels;
}) {
  const bodyLabel = labels?.body ?? "Message body…";
  const buttonLabel = labels?.button ?? "Button";
  const menuLabel = labels?.menu ?? "Menu";
  return (
    <div
      className={cn(
        "w-full max-w-[260px] overflow-hidden rounded-lg bg-card text-foreground shadow-sm ring-1 ring-border",
        className,
      )}
    >
      <div className="px-3 py-2">
        {payload.kind !== "carousel" && payload.header ? (
          <p className="mb-1 break-words text-sm font-semibold">
            {payload.header}
          </p>
        ) : null}
        <p className="whitespace-pre-wrap break-words text-sm">
          {payload.body || (
            <span className="text-muted-foreground">{bodyLabel}</span>
          )}
        </p>
        {payload.kind !== "carousel" && payload.footer ? (
          <p className="mt-1 break-words text-[11px] text-muted-foreground">
            {payload.footer}
          </p>
        ) : null}
      </div>
      {payload.kind === "carousel" ? (
        <div className="flex snap-x snap-mandatory gap-2 overflow-x-auto px-2 pb-2.5">
          {payload.cards.map((card, i) => (
            <div
              key={i}
              className="w-48 shrink-0 snap-start overflow-hidden rounded-md border border-border bg-background"
            >
              {card.media_url ? (
                card.media_type === "video" ? (
                  <video
                    src={card.media_url}
                    className="h-28 w-full bg-muted object-cover"
                    muted
                  />
                ) : (
                  <img
                    src={card.media_url}
                    alt={card.body || `Card ${i + 1}`}
                    className="h-28 w-full bg-muted object-cover"
                  />
                )
              ) : (
                <div className="flex h-28 w-full items-center justify-center bg-muted text-xs text-muted-foreground">
                  {card.media_type === "video" ? "Video" : "Image"} {i + 1}
                </div>
              )}
              {card.body ? (
                <p className="line-clamp-3 px-2.5 pt-2 text-xs text-foreground">
                  {card.body}
                </p>
              ) : null}
              <div className="mt-2 flex items-center justify-center gap-1 border-t border-border px-2 py-1.5 text-xs font-medium text-primary">
                <ExternalLink className="h-3 w-3 shrink-0" />
                <span className="truncate">{card.button_label || buttonLabel}</span>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {payload.kind === "buttons" ? (
        <div className="flex flex-col border-t border-border">
          {payload.buttons.map((b, i) => (
            <button
              key={b.id || i}
              type="button"
              disabled
              className="flex items-center justify-center gap-1.5 border-t border-border py-2 text-sm font-medium text-primary first:border-t-0"
            >
              <Reply className="h-3.5 w-3.5" />
              <span className="truncate">{b.title || buttonLabel}</span>
            </button>
          ))}
        </div>
      ) : payload.kind === "list" ? (
        <button
          type="button"
          disabled
          className="flex w-full items-center justify-center gap-1.5 border-t border-border py-2 text-sm font-medium text-primary"
        >
          <List className="h-3.5 w-3.5" />
          <span className="truncate">{payload.button_label || menuLabel}</span>
        </button>
      ) : null}
    </div>
  );
}

"use client";

import { X } from "lucide-react";
import { useEffect, type CSSProperties } from "react";
import { getApp, type AppId } from "./apps";
import type { Announcement } from "./announcements";
import { AppTile, DementaLogo } from "./common";

/** Confetti pieces: where they start (% across, % down), colour, shape, size and timing. */
const CONFETTI: [number, number, string, "square" | "star" | "diamond", number, number][] = [
  [8, 34, "#22d3a6", "square", 10, 0],
  [18, 14, "#60a5fa", "star", 14, 0.4],
  [30, 30, "#facc15", "diamond", 11, 1.1],
  [44, 6, "#f472b6", "square", 8, 0.7],
  [55, 18, "#facc15", "star", 16, 0.2],
  [64, 2, "#22d3a6", "square", 7, 1.4],
  [74, 22, "#d946ef", "diamond", 12, 0.9],
  [86, 10, "#60a5fa", "square", 9, 1.7],
  [92, 36, "#facc15", "diamond", 12, 0.5],
  [24, 44, "#f472b6", "diamond", 8, 1.9],
  [80, 44, "#22d3a6", "star", 11, 1.2],
];

const SHAPES = {
  square: "polygon(0 0,100% 0,100% 100%,0 100%)",
  diamond: "polygon(50% 0,100% 50%,50% 100%,0 50%)",
  star: "polygon(50% 0,61% 35%,98% 35%,68% 57%,79% 91%,50% 70%,21% 91%,32% 57%,2% 35%,39% 35%)",
};

/**
 * A celebratory pop-up for something new: a card with a picture in a bump on top, light rays and
 * confetti behind it, a list of "tickets", one big button and a round close button underneath.
 */
export function AnnouncementPopup({
  announcement: a,
  onClose,
  onOpenApp,
}: {
  announcement: Announcement;
  onClose: () => void;
  onOpenApp: (app: AppId) => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const celebrate = a.celebrate !== false;
  const go = (target: { app?: AppId; url?: string } | undefined) => {
    onClose();
    if (target?.app) onOpenApp(target.app);
    else if (target?.url) window.open(target.url, "_blank", "noopener");
  };

  return (
    <div
      className="announce-backdrop fixed inset-0 z-[9300] flex overflow-y-auto bg-black/45 px-4 py-6 backdrop-blur-[2px]"
      style={{ "--accent": a.accent ?? "#3b82f6" } as CSSProperties}
      onPointerDown={onClose}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="m-auto flex w-full max-w-[340px] flex-col items-center pt-24">
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="announce-title"
          className="announce-pop relative w-full"
          onPointerDown={(e) => e.stopPropagation()}
        >
          {celebrate && (
            <div aria-hidden="true" className="pointer-events-none absolute inset-x-[-40px] -top-28 h-64">
              <div className="announce-glow absolute top-[-22px] left-1/2 h-56 w-56 -translate-x-1/2" />
              <div className="announce-rays absolute top-[-54px] left-1/2 h-72 w-72 -translate-x-1/2" />
              {CONFETTI.map(([x, y, color, shape, size, delay], i) => (
                <span
                  key={i}
                  className="announce-confetti absolute"
                  style={{
                    left: `${x}%`,
                    top: `${y}%`,
                    width: size,
                    height: size,
                    background: color,
                    clipPath: SHAPES[shape],
                    borderRadius: shape === "square" ? 2 : 0,
                    animationDelay: `${delay}s`,
                  }}
                />
              ))}
            </div>
          )}

          {/* The card and its bump share one drop shadow so they read as one shape. */}
          <div className="relative drop-shadow-[0_24px_40px_rgba(0,0,0,0.28)]">
            <div className="absolute -top-14 left-1/2 h-[57px] w-36 -translate-x-1/2 rounded-t-[72px] bg-surface">
              <span className="announce-fillet-l absolute bottom-0 -left-5 h-5 w-5" />
              <span className="announce-fillet-r absolute -right-5 bottom-0 h-5 w-5" />
            </div>
            <div className="relative rounded-[28px] bg-surface px-5 pt-12 pb-5 text-center">
              <div className="announce-bob absolute -top-16 left-1/2 -translate-x-1/2">
                <Art art={a.art} />
              </div>

              <h2 id="announce-title" className="text-[22px] leading-tight font-bold text-balance text-slate-900">
                {a.title}
              </h2>
              {a.message && <p className="mt-2 text-[15px] text-slate-600">{a.message}</p>}

              {a.items && a.items.length > 0 && (
                <ul className="mt-5 space-y-3 text-left">
                  {a.items.map((item, i) => {
                    const Icon = item.icon;
                    const body = (
                      <>
                        <span className="announce-stub flex w-[72px] shrink-0 items-center justify-center text-white">
                          <Icon size={26} strokeWidth={2.2} />
                        </span>
                        <span className="announce-ticket-body min-w-0 flex-1 px-4 py-3">
                          <span className="announce-ticket-title block truncate text-lg leading-tight font-bold">{item.title}</span>
                          {item.caption && <span className="announce-ticket-caption mt-0.5 block truncate text-[13px]">{item.caption}</span>}
                        </span>
                        <span className="announce-notch absolute top-1/2 -left-1.5 h-3 w-3 -translate-y-1/2 rounded-full bg-surface" />
                        <span className="announce-notch absolute top-1/2 -right-1.5 h-3 w-3 -translate-y-1/2 rounded-full bg-surface" />
                      </>
                    );
                    const ticket = "relative flex min-h-[68px] w-full overflow-hidden rounded-2xl text-left";
                    return (
                      <li key={i}>
                        {item.app ? (
                          <button
                            onClick={() => go({ app: item.app })}
                            aria-label={`${item.title}: open ${getApp(item.app).name}`}
                            className={`${ticket} transition-transform hover:-translate-y-0.5 active:translate-y-0`}
                          >
                            {body}
                          </button>
                        ) : (
                          <div className={ticket}>{body}</div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}

              <button
                autoFocus
                onClick={() => go(a.action)}
                className="mt-6 h-12 w-full rounded-full bg-blue-600 text-[17px] font-semibold text-white shadow-[0_6px_16px_rgba(37,99,235,0.35)] transition-colors hover:bg-blue-700 active:bg-blue-800"
              >
                {a.action?.label ?? "Got it"}
              </button>
            </div>
          </div>
        </div>

        <button
          aria-label="Close"
          onClick={onClose}
          onPointerDown={(e) => e.stopPropagation()}
          className="announce-pop mt-6 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white ring-2 ring-white/90 transition-colors hover:bg-white/15"
        >
          <X size={22} strokeWidth={2.2} />
        </button>
      </div>
    </div>
  );
}

function Art({ art }: { art: Announcement["art"] }) {
  if (art === "logo") return <DementaLogo size={84} />;
  if ("app" in art) return <AppTile app={getApp(art.app)} size={84} />;
  if ("image" in art) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={art.image} alt="" width={96} height={96} draggable={false} className="h-24 w-24 object-contain" />;
  }
  const Icon = art.icon;
  return (
    <span className="flex h-[84px] w-[84px] items-center justify-center rounded-[22px] shadow-lg" style={{ background: art.color }}>
      <Icon color="#fff" size={46} strokeWidth={2} />
    </span>
  );
}

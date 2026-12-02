// Announcements: the pop-ups Dementa OS shows on the desktop after signing in, to tell people
// about something new. We write them here; each one pops up once per computer (closing it or
// pressing its button marks it as seen).
//
// To add one, put a new entry at the top of ANNOUNCEMENTS with a new `id`. Only the newest unseen
// one shows per sign-in, so people never get a pile of pop-ups at once.
//
// To preview while designing, open Dementa OS with ?announcement=<id> in the address — it shows
// that announcement every time, whether it's been seen, its dates or its audience.

import { FileText, PenLine, Sheet, type LucideIcon } from "lucide-react";
import type { AppId } from "./apps";

export interface AnnouncementItem {
  icon: LucideIcon;
  /** Big line on the ticket, e.g. "Sheets". */
  title: string;
  /** Small line under it. */
  caption?: string;
  /** Opens this app when the ticket is pressed. */
  app?: AppId;
}

export interface Announcement {
  /** Never reuse an id: it's how we remember who has seen what. */
  id: string;
  title: string;
  message?: string;
  /** The picture in the bump above the card: an app's tile, any icon, a picture under public/, or our logo. */
  art: { app: AppId } | { icon: LucideIcon; color: string } | { image: string } | "logo";
  /** Colour of the tickets and the burst of light, e.g. "#f59e0b". Defaults to Dementa blue. */
  accent?: string;
  items?: AnnouncementItem[];
  /** The big button. Without one the button just says "Got it". */
  action?: { label: string; app?: AppId; url?: string };
  /** Only show between these dates (YYYY-MM-DD, inclusive). */
  starts?: string;
  ends?: string;
  /** Who sees it. Defaults to everyone. */
  audience?: "everyone" | "signed-in" | "guests";
  /** Confetti and light rays behind the card. On by default. */
  celebrate?: boolean;
}

export const ANNOUNCEMENTS: Announcement[] = [
  {
    id: "2026-11-new-apps",
    title: "New apps on your desktop",
    message: "Write, count and draw — all in Dementa.",
    art: "logo",
    accent: "#f59e0b",
    items: [
      { icon: Sheet, title: "Sheets", caption: "Formulas, charts and .xlsx files", app: "sheets" },
      { icon: PenLine, title: "Whiteboard", caption: "Draw and explain ideas", app: "whiteboard" },
      { icon: FileText, title: "Docs on your phone", caption: "Now fits small screens", app: "docs" },
    ],
    action: { label: "Try Sheets", app: "sheets" },
  },
];

const SEEN_KEY = "dementa-os:announcements-seen";

function seenIds(): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]");
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

export function markAnnouncementSeen(id: string) {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify([...new Set([...seenIds(), id])]));
  } catch {
    // Storage blocked: it may show again next time, which is harmless.
  }
}

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** The announcement to show now, if any. */
export function nextAnnouncement(signedIn: boolean): Announcement | null {
  const preview = new URLSearchParams(window.location.search).get("announcement");
  if (preview) return ANNOUNCEMENTS.find((a) => a.id === preview) ?? null;

  const seen = new Set(seenIds());
  const now = today();
  return (
    ANNOUNCEMENTS.find((a) => {
      if (seen.has(a.id)) return false;
      if (a.starts && now < a.starts) return false;
      if (a.ends && now > a.ends) return false;
      if (a.audience === "signed-in" && !signedIn) return false;
      if (a.audience === "guests" && signedIn) return false;
      return true;
    }) ?? null
  );
}

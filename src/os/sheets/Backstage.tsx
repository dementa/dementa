"use client";

// Sheets' File screen (Excel's "backstage"): Info, New, Open, Save, Save as, and the Open and
// Save as windows, which are the Files app.

import { ArrowLeft, Download, FilePlus, FileSpreadsheet, FolderOpen, Info, Save, SaveAll, X, type LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { FilesApp } from "../FilesApp";
import { RIBBON_GREEN } from "./Ribbon";

/** Files Sheets can open: Excel workbooks and CSV (comma- or tab-separated) text. */
export const SHEETS_OPENABLE = /\.(xlsx|xlsm|csv|tsv|txt)$/i;

type Page = "info" | "new" | "open";

interface Props {
  title: string;
  path: string | null;
  dirty: boolean;
  sheets: number;
  cells: number;
  onClose: () => void;
  onNew: () => void;
  onOpen: () => void;
  onSave: () => void;
  onSaveAs: (kind: "xlsx" | "csv") => void;
  onDownload: (kind: "xlsx" | "csv") => void;
}

export function SheetsBackstage(p: Props) {
  const [page, setPage] = useState<Page>("info");
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && p.onClose();
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [p]);
  const item = (icon: LucideIcon, label: string, onClick: () => void, selected = false) => {
    const Icon = icon;
    return (
      <button onClick={onClick} className={`flex w-full items-center gap-3 px-5 py-2.5 text-left text-sm ${selected ? "bg-white/20 font-medium" : "hover:bg-white/10"}`}>
        <Icon size={18} /> {label}
      </button>
    );
  };
  return (
    <div className="absolute inset-0 z-30 flex bg-surface text-slate-800">
      <nav className="flex w-52 shrink-0 flex-col py-3 text-white" style={{ background: RIBBON_GREEN }}>
        <button onClick={p.onClose} aria-label="Back to the workbook" title="Back (Esc)" className="mx-3 mb-3 w-fit rounded-full p-2 hover:bg-white/15">
          <ArrowLeft size={20} />
        </button>
        {item(Info, "Info", () => setPage("info"), page === "info")}
        {item(FilePlus, "New", () => setPage("new"), page === "new")}
        {item(FolderOpen, "Open", () => setPage("open"), page === "open")}
        <span className="mx-5 my-2 h-px bg-white/25" />
        {item(Save, "Save", p.onSave)}
        {item(SaveAll, "Save as", () => p.onSaveAs("xlsx"))}
        {item(FileSpreadsheet, "Save as CSV", () => p.onSaveAs("csv"))}
        <span className="mx-5 my-2 h-px bg-white/25" />
        {item(Download, "Download a copy", () => p.onDownload("xlsx"))}
        {item(Download, "Download as CSV", () => p.onDownload("csv"))}
      </nav>
      <main className="min-w-0 flex-1 overflow-y-auto px-10 py-8">
        {page === "info" ? (
          <>
            <h1 className="mb-6 text-3xl font-light">Info</h1>
            <h2 className="text-xl font-semibold">{p.title}</h2>
            <p className="mb-6 text-sm text-slate-500">{p.path ? `Dementa Cloud › ${p.path.split("/").join(" › ")}` : "Not saved yet"}</p>
            <dl className="grid max-w-md grid-cols-[auto_1fr] gap-x-8 gap-y-2 text-sm">
              <dt className="text-slate-500">Status</dt>
              <dd>{p.dirty ? "Has changes that aren't saved" : p.path ? "Saved" : "New workbook"}</dd>
              <dt className="text-slate-500">Sheets</dt>
              <dd>{p.sheets}</dd>
              <dt className="text-slate-500">Cells with something in them</dt>
              <dd>{p.cells.toLocaleString()}</dd>
            </dl>
          </>
        ) : page === "new" ? (
          <>
            <h1 className="mb-6 text-3xl font-light">New</h1>
            <button onClick={p.onNew} className="group flex w-40 flex-col items-center gap-2 text-sm">
              <span className="grid h-32 w-40 grid-cols-4 grid-rows-6 overflow-hidden rounded-sm bg-white shadow ring-1 ring-black/10 group-hover:ring-2 group-hover:ring-emerald-600">
                {Array.from({ length: 24 }, (_, i) => (
                  <span key={i} className="border-r border-b border-slate-200" />
                ))}
              </span>
              Blank workbook
            </button>
          </>
        ) : (
          <>
            <h1 className="mb-6 text-3xl font-light">Open</h1>
            <button onClick={p.onOpen} className="flex items-center gap-3 rounded-lg px-4 py-3 text-left hover:bg-slate-100">
              <FolderOpen size={32} className="text-amber-500" />
              <span>
                <span className="block font-medium">Dementa Cloud</span>
                <span className="block text-sm text-slate-500">Browse your folders</span>
              </span>
            </button>
          </>
        )}
      </main>
    </div>
  );
}

export function SheetsFileDialog(p: {
  mode: "open" | "save";
  folder: string;
  name: string;
  extension: ".xlsx" | ".csv";
  onCancel: () => void;
  onPick: (path: string) => void;
  onComputerFile: (file: File) => void;
}) {
  const title = p.mode === "open" ? "Open" : p.extension === ".csv" ? "Save as CSV" : "Save as";
  return (
    <div className="absolute inset-0 z-40 flex items-center justify-center bg-black/30 p-4">
      <div role="dialog" aria-label={title} className="menu-pop flex h-[min(540px,100%)] w-[min(860px,100%)] flex-col overflow-hidden rounded-xl bg-surface text-slate-800 shadow-2xl ring-1 ring-black/10">
        <div className="flex h-9 shrink-0 items-center border-b border-slate-200 bg-slate-50 pr-1 pl-4 text-sm font-medium">
          <span className="flex-1">{title}</span>
          <button type="button" aria-label="Close" title="Close" onClick={p.onCancel} className="rounded p-1.5 hover:bg-slate-200">
            <X size={16} />
          </button>
        </div>
        <div className="min-h-0 flex-1">
          <FilesApp
            picker={{
              mode: p.mode,
              folder: p.folder,
              name: p.name,
              accept: p.mode === "open" ? SHEETS_OPENABLE : p.extension === ".csv" ? /\.csv$/i : /\.xlsx$/i,
              extension: p.extension,
              onPick: p.onPick,
              onCancel: p.onCancel,
              fromComputer: { accept: ".xlsx,.xlsm,.csv,.tsv,.txt", onFile: p.onComputerFile },
            }}
          />
        </div>
      </div>
    </div>
  );
}

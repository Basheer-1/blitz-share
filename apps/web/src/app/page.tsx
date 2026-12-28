"use client";

import { useRef, useState } from "react";
import { ArrowDownToLine, ArrowUpFromLine, Check, File as FileIcon, FilePlus2, Link2, LockKeyhole, MonitorSmartphone, ShieldCheck, Zap } from "lucide-react";

export default function Home() {
  const inputRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [mode, setMode] = useState<"send" | "receive">("send");

  const addFiles = (incoming: FileList | null) => {
    if (!incoming) return;
    setFiles((current) => [...current, ...Array.from(incoming)]);
  };

  const formatSize = (bytes: number) => {
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  };

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-6xl flex-col px-5 py-7 sm:px-8">
      <header className="flex items-center justify-between border-b border-white/10 pb-6">
        <a href="/" className="flex items-center gap-3" aria-label="Blitz Share home">
          <span className="grid size-10 place-items-center rounded-xl bg-lime-300 text-slate-950"><Zap size={22} fill="currentColor" /></span>
          <span className="text-lg font-semibold tracking-tight">blitz<span className="text-lime-300">share</span></span>
        </a>
        <div className="flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs text-slate-400">
          <span className="size-2 rounded-full bg-lime-300" /> Private by design
        </div>
      </header>

      <section className="mx-auto flex w-full max-w-3xl flex-1 flex-col items-center justify-center py-16 text-center">
        <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-lime-300/20 bg-lime-300/[0.07] px-4 py-2 text-xs font-medium text-lime-200">
          <ShieldCheck size={14} /> Your files stay between your devices
        </div>
        <h1 className="max-w-2xl text-4xl font-semibold leading-tight tracking-tight sm:text-6xl">
          Send files at the speed of <span className="text-lime-300">thought.</span>
        </h1>
        <p className="mt-5 max-w-xl text-base leading-7 text-slate-400 sm:text-lg">
          Fast, direct file sharing. No cloud uploads, no accounts, no file storage on our servers.
        </p>

        <div className="mt-10 grid w-full max-w-md grid-cols-2 rounded-2xl border border-white/10 bg-white/[0.035] p-1.5">
          <button onClick={() => setMode("send")} className={`flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-medium transition ${mode === "send" ? "bg-lime-300 text-slate-950" : "text-slate-400 hover:text-white"}`}>
            <ArrowUpFromLine size={17} /> Send files
          </button>
          <button onClick={() => setMode("receive")} className={`flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-medium transition ${mode === "receive" ? "bg-lime-300 text-slate-950" : "text-slate-400 hover:text-white"}`}>
            <ArrowDownToLine size={17} /> Receive
          </button>
        </div>

        {mode === "send" ? (
          <div className="mt-5 w-full rounded-3xl border border-dashed border-white/20 bg-white/[0.025] p-7 sm:p-10">
            <input ref={inputRef} type="file" multiple className="hidden" onChange={(event) => addFiles(event.target.files)} />
            <button onClick={() => inputRef.current?.click()} className="mx-auto grid size-16 place-items-center rounded-2xl border border-lime-300/20 bg-lime-300/10 text-lime-200 transition hover:bg-lime-300/15">
              <FilePlus2 size={28} />
            </button>
            <h2 className="mt-5 text-lg font-semibold">Choose files to share</h2>
            <p className="mt-2 text-sm text-slate-500">Select one or more files from your device</p>
            <button onClick={() => inputRef.current?.click()} className="mt-6 rounded-xl bg-lime-300 px-6 py-3 text-sm font-semibold text-slate-950 transition hover:bg-lime-200">Browse files</button>
            {files.length > 0 && (
              <div className="mt-7 space-y-2 text-left">
                {files.map((file, index) => (
                  <div key={`${file.name}-${index}`} className="flex items-center justify-between rounded-xl border border-white/10 bg-black/20 px-4 py-3 text-sm">
                    <span className="flex min-w-0 items-center gap-3"><FileIcon size={16} className="shrink-0 text-lime-300" /><span className="truncate">{file.name}</span></span>
                    <span className="ml-3 shrink-0 text-xs text-slate-500">{formatSize(file.size)}</span>
                  </div>
                ))}
                <p className="pt-2 text-xs text-amber-200/80">File selection preview only — peer connection and transfer are not wired up yet.</p>
              </div>
            )}
          </div>
        ) : (
          <div className="mt-5 w-full rounded-3xl border border-white/10 bg-white/[0.025] p-8 sm:p-10">
            <div className="mx-auto grid size-16 place-items-center rounded-2xl border border-white/10 bg-white/5 text-slate-300"><Link2 size={27} /></div>
            <h2 className="mt-5 text-lg font-semibold">Have a share link?</h2>
            <p className="mt-2 text-sm text-slate-500">Open the link shared by the sender to join their transfer room.</p>
            <p className="mt-6 rounded-xl border border-white/10 bg-black/20 px-4 py-3 text-sm text-slate-500">Receiver flow is coming in the next milestone.</p>
          </div>
        )}

        <div className="mt-8 flex flex-wrap items-center justify-center gap-x-6 gap-y-3 text-xs text-slate-500">
          <span className="flex items-center gap-2"><LockKeyhole size={14} /> Encrypted connection</span>
          <span className="flex items-center gap-2"><MonitorSmartphone size={14} /> Device to device</span>
          <span className="flex items-center gap-2"><Check size={14} /> No cloud storage</span>
        </div>
      </section>

      <footer className="flex flex-col items-center justify-between gap-3 border-t border-white/10 py-5 text-xs text-slate-600 sm:flex-row">
        <span>© {new Date().getFullYear()} Blitz Share</span>
        <span>Built for private, direct transfers.</span>
      </footer>
    </main>
  );
}

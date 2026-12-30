"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowDownToLine, ArrowUpFromLine, Check, Copy, File as FileIcon,
  FilePlus2, Link2, LockKeyhole, MonitorSmartphone, ShieldCheck,
  Upload, X, Zap
} from "lucide-react";
import { createRoomId, createReconnectToken, createTransferKey, deleteReceiveCheckpoint, importTransferKey, listReceiveCheckpoints, P2PSession, ReceiveCheckpoint, ResumeOffer, saveReceivedFile } from "@/lib/p2p";
import { warmSignalingService } from "@/lib/distributed-board";

type Progress = { fileName: string; sent: number; total: number; direction: "sending" | "receiving" };
type Download = Parameters<typeof saveReceivedFile>[0];

const formatSize = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

const getSignalingUrl = () => {
  const configured = process.env.NEXT_PUBLIC_SIGNALING_URL;
  const signalingUrl = configured || (
    window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1"
      ? "ws://localhost:4000/signal"
      : ""
  );
  if (!signalingUrl) {
    throw new Error("Signaling server is not configured. Set NEXT_PUBLIC_SIGNALING_URL in the web app environment.");
  }
  const parsed = new URL(signalingUrl);
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    throw new Error("The signaling URL must use ws:// or wss://.");
  }
  if (window.location.protocol === "https:" && parsed.protocol !== "wss:") {
    throw new Error("Secure pages require a wss:// signaling URL so reconnect capabilities stay protected in transit.");
  }
  return parsed.toString();
};

export default function Home() {
  const inputRef = useRef<HTMLInputElement>(null);
  const sessionRef = useRef<P2PSession | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [mode, setMode] = useState<"send" | "receive">("send");
  const [roomId, setRoomId] = useState("");
  const [status, setStatus] = useState("Not connected");
  const [error, setError] = useState("");
  const [progress, setProgress] = useState<Progress | null>(null);
  const [downloads, setDownloads] = useState<Download[]>([]);
  const [copied, setCopied] = useState(false);
  const [checkpoints, setCheckpoints] = useState<ReceiveCheckpoint[]>([]);
  const [checkpointBusy, setCheckpointBusy] = useState(false);
  const [resumeOffers, setResumeOffers] = useState<ResumeOffer[]>([]);
  const [resumeBusy, setResumeBusy] = useState(false);
  const [sendBusy, setSendBusy] = useState(false);

  const startSession = useCallback((role: "sender" | "receiver", id: string, key: CryptoKey | null, reconnectToken: string, receiverReconnectToken?: string, transferKeyValue?: string) => {
    sessionRef.current?.close();
    setError("");
    setProgress(null);
    setStatus("Starting connection…");
    try {
      sessionRef.current = new P2PSession({
        roomId: id,
        role,
        reconnectToken,
        receiverReconnectToken,
        signalingUrl: getSignalingUrl(),
        encryptionKey: key,
        transferKeyValue,
        onStatus: setStatus,
        onProgress: setProgress,
        onError: setError,
        onReceived: (file) => {
          setDownloads((current) => [...current, file]);
          void listReceiveCheckpoints().then(setCheckpoints).catch(() => setCheckpoints([]));
        },
        onResumeOffers: setResumeOffers
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not start a session.");
    }
  }, []);

  useEffect(() => {
    let active = true;
    const params = new URLSearchParams(window.location.search);
    const incomingRoom = params.get("room")?.toUpperCase();
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const incomingKey = fragment.get("key");
    const legacyReceiverToken = fragment.get("peer");
    if (incomingRoom) {
      setRoomId(incomingRoom);
      const senderToken = params.get("owner") === "1" ? localStorage.getItem(`blitz-share-sender:${incomingRoom}`) : null;
      const receiverToken = localStorage.getItem(`blitz-share-receiver:${incomingRoom}`) || fragment.get("peer");
      const storedKey = localStorage.getItem(`blitz-share-key:${incomingRoom}`);
      if (senderToken) {
        setMode("send");
        const keyValue = incomingKey || storedKey;
        if (keyValue) {
          void importTransferKey(keyValue).then((key) => {
            if (!active) return;
            startSession("sender", incomingRoom, key, senderToken, legacyReceiverToken || undefined, keyValue);
          }).catch((cause: unknown) => {
            setError(cause instanceof Error ? cause.message : "The room security key is invalid.");
          });
        } else setError("The original room key is missing. Create a new room.");
      } else if (receiverToken && incomingKey) {
        setMode("receive");
        void importTransferKey(incomingKey).then((key) => {
          if (!active) return;
          startSession("receiver", incomingRoom, key, receiverToken);
        }).catch((cause: unknown) => {
          setError(cause instanceof Error ? cause.message : "The room security key is invalid.");
        });
      } else if (receiverToken) {
        setMode("receive");
        startSession("receiver", incomingRoom, null, receiverToken);
      } else {
        setMode("receive");
      }
    }
    return () => {
      active = false;
      sessionRef.current?.close();
    };
  }, [startSession]);

  const refreshCheckpoints = async () => {
    try {
      setCheckpoints(await listReceiveCheckpoints());
    } catch {
      setCheckpoints([]);
    }
  };

  useEffect(() => {
    void refreshCheckpoints();
    // Start waking the Local Wi-Fi signaling service as soon as the website opens.
    // Keep it warm while this tab remains open so the Local Wi-Fi page is ready.
    void warmSignalingService().catch(() => undefined);
    const warmupTimer = window.setInterval(() => {
      void warmSignalingService().catch(() => undefined);
    }, 8 * 60_000);
    return () => window.clearInterval(warmupTimer);
  }, []);

  const discardCheckpoint = async (checkpoint: ReceiveCheckpoint) => {
    setCheckpointBusy(true);
    try {
      await deleteReceiveCheckpoint(checkpoint);
      await refreshCheckpoints();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not discard this saved checkpoint.");
    } finally {
      setCheckpointBusy(false);
    }
  };

  const addFiles = (incoming: FileList | null) => {
    if (incoming) setFiles((current) => [...current, ...Array.from(incoming)]);
  };

  const createRoom = async () => {
    try {
      sessionRef.current?.close();
      const id = createRoomId();
      const { encryptionKey: key, fragmentValue } = await createTransferKey();
      const senderToken = createReconnectToken();
      localStorage.setItem(`blitz-share-sender:${id}`, senderToken);
      localStorage.setItem(`blitz-share-key:${id}`, fragmentValue);
      const url = new URL(window.location.href);
      url.search = "";
      url.hash = "";
      url.searchParams.set("room", id);
      url.searchParams.set("owner", "1");
      window.history.replaceState({}, "", url.toString());
      setRoomId(id);
      setError("");
      startSession("sender", id, key, senderToken, undefined, fragmentValue);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create a secure room.");
    }
  };

  const joinRoom = async () => {
    const candidate = roomId.trim().toUpperCase();
    if (!/^[A-HJ-NP-Z2-9]{10}$/.test(candidate)) {
      setError("Enter the 10-character room code shown on the sender's device.");
      return;
    }
    const reconnectToken = localStorage.getItem(`blitz-share-receiver:${candidate}`) || createReconnectToken();
    localStorage.setItem(`blitz-share-receiver:${candidate}`, reconnectToken);
    const url = new URL(window.location.href);
    url.search = "";
    url.hash = "";
    url.searchParams.set("room", candidate);
    window.history.replaceState({}, "", url.toString());
    setRoomId(candidate);
    setError("");
    startSession("receiver", candidate, null, reconnectToken);
  };

  const sendFiles = async () => {
    if (!files.length || sendBusy) {
      if (!files.length) setError("Choose at least one file first.");
      return;
    }
    setSendBusy(true);
    setError("");
    try {
      if (!sessionRef.current) await createRoom();
      const session = sessionRef.current;
      if (!session) throw new Error("Could not start the secure room.");
      await session.sendFiles(files);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "File transfer failed.");
    } finally {
      setSendBusy(false);
    }
  };

  const resumeFile = async (offer: ResumeOffer) => {
    const source = files.find((file) => file.name === offer.name && file.size === offer.size &&
      (file.type || "application/octet-stream") === offer.mimeType);
    if (!source) {
      setError(`Select the original file “${offer.name}” (${formatSize(offer.size)}) first.`);
      return;
    }
    setResumeBusy(true);
    setError("");
    try {
      await sessionRef.current?.resumeFile(source, offer);
      setResumeOffers((current) => current.filter((item) => item.transferId !== offer.transferId));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not resume this transfer.");
    } finally {
      setResumeBusy(false);
    }
  };

  const disconnect = () => {
    sessionRef.current?.close();
    sessionRef.current = null;
    setStatus("Disconnected");
    setProgress(null);
  };

  const progressPercent = progress && progress.total > 0 ? Math.round((progress.sent / progress.total) * 100) : progress ? 100 : 0;

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-6xl flex-col px-5 py-7 sm:px-8">
      <header className="flex items-center justify-between border-b border-white/10 pb-6">
        <Link href="/" className="flex items-center gap-3" aria-label="Blitz Share home">
          <span className="grid size-10 place-items-center rounded-xl bg-lime-300 text-slate-950"><Zap size={22} fill="currentColor" /></span>
          <span className="text-lg font-semibold tracking-tight">blitz<span className="text-lime-300">share</span></span>
        </Link>
        <div className="flex items-center gap-3">
          <Link href="/local" className="rounded-full border border-lime-300/25 bg-lime-300/[0.06] px-3 py-2 text-xs font-medium text-lime-200 hover:bg-lime-300/10">Local Wi-Fi</Link>
          <div className="flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs text-slate-400">
            <span className={`size-2 rounded-full ${status.includes("connected") || status.includes("Connected") ? "bg-lime-300" : "bg-slate-500"}`} /> {status}
          </div>
        </div>
      </header>

      <section className="mx-auto flex w-full max-w-3xl flex-1 flex-col items-center justify-center py-14 text-center">
        <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-lime-300/20 bg-lime-300/[0.07] px-4 py-2 text-xs font-medium text-lime-200">
          <ShieldCheck size={14} /> Peer-to-peer file sharing
        </div>
        <h1 className="max-w-2xl text-4xl font-semibold leading-tight tracking-tight sm:text-6xl">
          Send files at the speed of <span className="text-lime-300">thought.</span>
        </h1>
        <p className="mt-5 max-w-xl text-base leading-7 text-slate-400 sm:text-lg">
          Files travel directly between browsers, protected by AES-256-GCM and WebRTC encryption. On the same Wi-Fi, WebRTC attempts a local direct route; across networks, join with a room code. No central file storage.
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
                <button onClick={sendFiles} disabled={sendBusy} className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-lime-300 px-5 py-3 text-sm font-semibold text-slate-950 transition hover:bg-lime-200 disabled:cursor-wait disabled:opacity-50">
                  <Upload size={16} /> {sendBusy ? "Waiting / sending…" : `Send ${files.length} file${files.length === 1 ? "" : "s"}`}
                </button>
                <p className="text-center text-xs text-slate-500">You can queue the transfer now. It starts automatically when the receiver joins.</p>
              </div>
            )}
            {resumeOffers.length > 0 && (
              <div className="mt-6 rounded-2xl border border-lime-300/20 bg-lime-300/[0.05] p-4 text-left">
                <p className="text-sm font-semibold text-lime-100">Interrupted transfers available</p>
                <p className="mt-1 text-xs leading-5 text-slate-500">Select the original source file above. Blitz Share verifies its saved prefix before sending only the remaining bytes.</p>
                {resumeOffers.map((offer) => {
                  const matchingFile = files.some((file) => file.name === offer.name && file.size === offer.size &&
                    (file.type || "application/octet-stream") === offer.mimeType);
                  return (
                    <div key={offer.transferId} className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/20 px-3 py-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">{offer.name}</p>
                        <p className="mt-1 text-xs text-slate-500">{formatSize(offer.committedOffset)} of {formatSize(offer.size)} verified checkpoint</p>
                      </div>
                      <button disabled={resumeBusy || !matchingFile || !status.includes("ready to transfer")} onClick={() => { void resumeFile(offer); }} className="shrink-0 rounded-lg bg-lime-300 px-3 py-2 text-xs font-semibold text-slate-950 disabled:opacity-40">Resume</button>
                    </div>
                  );
                })}
              </div>
            )}
            {roomId && mode === "send" ? (
              <div className="mt-6 rounded-2xl border border-lime-300/20 bg-lime-300/[0.06] p-4 text-left">
                <p className="text-sm font-medium text-lime-100">Room code</p>
                <p className="mt-2 text-center font-mono text-3xl font-bold tracking-[0.22em] text-white">{roomId}</p>
                <button onClick={() => { void navigator.clipboard.writeText(roomId); setCopied(true); window.setTimeout(() => setCopied(false), 2000); }} className="mt-3 flex items-center gap-2 rounded-lg border border-lime-300/20 px-3 py-2 text-xs font-medium text-lime-200">
                  <Copy size={14} /> {copied ? "Copied" : "Copy room code"}
                </button>
                <p className="mt-2 text-xs leading-5 text-slate-500">Give this code to the receiver. The file itself travels directly between devices; the signaling server only helps them connect.</p>
              </div>
            ) : (
              <button onClick={createRoom} className="mt-6 w-full rounded-xl border border-lime-300/30 bg-lime-300/10 px-5 py-3 text-sm font-semibold text-lime-200 transition hover:bg-lime-300/15">Create room code</button>
            )}
          </div>
        ) : (
          <div className="mt-5 w-full rounded-3xl border border-white/10 bg-white/[0.025] p-8 sm:p-10">
            <div className="mx-auto grid size-16 place-items-center rounded-2xl border border-white/10 bg-white/5 text-slate-300"><Link2 size={27} /></div>
            <h2 className="mt-5 text-lg font-semibold">Join with a room code</h2>
            <p className="mt-2 text-sm text-slate-500">Enter the short code shown on the sender&apos;s screen. The encryption key is exchanged only after the secure peer connection opens.</p>
            <input value={roomId} onChange={(event) => setRoomId(event.target.value.toUpperCase())} maxLength={10} placeholder="10-character room code" autoCapitalize="characters" className="mt-6 w-full rounded-xl border border-white/10 bg-black/30 px-4 py-3 text-center font-mono text-lg tracking-[0.18em] text-white uppercase outline-none placeholder:font-sans placeholder:tracking-normal placeholder:text-slate-600 focus:border-lime-300/50" />
            <button onClick={joinRoom} disabled={!/^[A-HJ-NP-Z2-9]{10}$/.test(roomId.trim().toUpperCase())} className="mt-4 w-full rounded-xl bg-lime-300 px-5 py-3 text-sm font-semibold text-slate-950 transition hover:bg-lime-200 disabled:cursor-not-allowed disabled:opacity-40">Join room</button>
          </div>
        )}


        {checkpoints.length > 0 && (
          <div className="mt-5 w-full rounded-2xl border border-amber-300/20 bg-amber-300/[0.04] p-5 text-left">
            <div className="flex items-center justify-between gap-3">
              <p className="text-sm font-semibold text-amber-100">Interrupted transfers</p>
              <span className="text-xs text-slate-500">{checkpoints.length} saved checkpoint{checkpoints.length === 1 ? "" : "s"}</span>
            </div>
            <p className="mt-1 text-xs leading-5 text-slate-500">Partial files stay in this browser. When the sender reconnects to this room, the saved checkpoint can be offered for verified resume.</p>
            {checkpoints.map((checkpoint) => (
              <div key={checkpoint.transferId} className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/20 px-4 py-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{checkpoint.name}</p>
                  <p className="mt-1 text-xs text-slate-500">{formatSize(checkpoint.committedOffset)} of {formatSize(checkpoint.size)} saved</p>
                </div>
                <button disabled={checkpointBusy} onClick={() => { void discardCheckpoint(checkpoint); }} className="shrink-0 rounded-lg border border-red-400/25 px-3 py-2 text-xs font-medium text-red-200 disabled:opacity-40">Discard</button>
              </div>
            ))}
          </div>
        )}

        {progress && (
          <div className="mt-5 w-full rounded-2xl border border-white/10 bg-white/[0.035] p-5 text-left">
            <div className="flex items-center justify-between gap-3 text-sm"><span className="truncate font-medium">{progress.fileName}</span><span className="shrink-0 text-xs text-slate-400">{progressPercent}%</span></div>
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full bg-lime-300 transition-all" style={{ width: `${progressPercent}%` }} /></div>
            <p className="mt-2 text-xs text-slate-500">{progress.direction === "sending" ? "Sending" : "Receiving"} · {formatSize(progress.sent)} of {formatSize(progress.total)}</p>
            <button onClick={() => sessionRef.current?.cancelTransfer()} className="mt-4 rounded-lg border border-red-400/25 px-3 py-2 text-xs font-medium text-red-200 transition hover:bg-red-400/10">Cancel transfer</button>
          </div>
        )}

        {downloads.length > 0 && (
          <div className="mt-5 w-full rounded-2xl border border-lime-300/20 bg-lime-300/[0.05] p-5 text-left">
            <p className="text-sm font-semibold text-lime-100">Files received and verified</p>
            <p className="mt-1 text-xs text-slate-500">Files are staged on browser-managed disk storage. Save each file to your device.</p>
            {downloads.map((file, index) => (
              <button key={`${file.name}-${index}`} onClick={() => { void saveReceivedFile(file).then(() => setDownloads((current) => current.filter((item) => item.storageName !== file.storageName))).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Could not save the received file.")); }} className="mt-3 flex w-full items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/20 px-4 py-3 text-left text-sm hover:border-lime-300/30">
                <span className="flex min-w-0 items-center gap-2"><FileIcon size={16} className="shrink-0 text-lime-300" /><span className="truncate">{file.name}</span></span>
                <span className="shrink-0 text-xs text-slate-500">{formatSize(file.size)} · Save to device</span>
              </button>
            ))}
          </div>
        )}

        {error && <div role="alert" className="mt-5 w-full rounded-xl border border-red-400/20 bg-red-400/[0.06] px-4 py-3 text-left text-sm text-red-200">{error}</div>}

        {roomId && (
          <button onClick={disconnect} className="mt-4 flex items-center gap-2 text-xs text-slate-500 hover:text-white"><X size={13} /> Disconnect session</button>
        )}

        <div className="mt-8 flex flex-wrap items-center justify-center gap-x-6 gap-y-3 text-xs text-slate-500">
          <span className="flex items-center gap-2"><LockKeyhole size={14} /> AES-256-GCM + DTLS</span>
          <span className="flex items-center gap-2"><MonitorSmartphone size={14} /> Device to device</span>
          <span className="flex items-center gap-2"><Check size={14} /> No cloud file storage</span>
        </div>
      </section>

      <footer className="flex flex-col items-center justify-between gap-3 border-t border-white/10 py-5 text-xs text-slate-600 sm:flex-row">
        <span>© {new Date().getFullYear()} Blitz Share</span>
        <span>Early development · Direct connection depends on network conditions.</span>
      </footer>
    </main>
  );
}

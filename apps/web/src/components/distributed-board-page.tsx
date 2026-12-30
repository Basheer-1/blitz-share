"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft, Download, File as FileIcon, FilePlus2, LoaderCircle, Trash2, Wifi, Archive
} from "lucide-react";
import {
  ANONYMOUS_DROP_ID, ANONYMOUS_DROP_TOKEN, DistributedBoardClient,
  getPersistentPeerId, warmSignalingService, type BoardEvent, type BoardFileRecord,
  type BoardPeer
} from "@/lib/distributed-board";
import { BoardPeerManager } from "@/lib/board-peer-manager";
import {
  clearBoardData, deleteStoredBoardFile, getStoredBoardFile, listBoardCatalogue, listBoardTombstones,
  listStoredBoardFiles, storeBoardCatalogue, storeBoardFile, storeBoardTombstones,
  storeReceivedBoardFile
} from "@/lib/board-storage";
import { createZipBlob } from "@/lib/zip";
import type { IncomingFileOffer, ReceivedFile } from "@/lib/p2p";

const formatSize = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

export default function DistributedBoardPage() {
  const clientRef = useRef<DistributedBoardClient | null>(null);
  const connectionPromiseRef = useRef<Promise<void> | null>(null);
  const managerRef = useRef<BoardPeerManager | null>(null);
  const filesRef = useRef<BoardFileRecord[]>([]);
  const boardIdRef = useRef("");
  const peersRef = useRef<BoardPeer[]>([]);
  const expectedRequestsRef = useRef(new Set<string>());
  const lastActivitySignalRef = useRef(0);
  const bulkReceiversRef = useRef(new Map<string, (file: File) => void>());
  const bulkPromisesRef = useRef(new Map<string, Promise<File>>());
  const [peerId, setPeerId] = useState("");
  const [peers, setPeers] = useState<BoardPeer[]>([]);
  const [files, setFiles] = useState<BoardFileRecord[]>([]);
  const [status, setStatus] = useState("Not connected");
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState("");
  const [busyFiles, setBusyFiles] = useState<string[]>([]);
  const [downloadingAll, setDownloadingAll] = useState(false);
  const lastForcedReconnectAtRef = useRef(0);
  const filePickerOpenedAtRef = useRef(0);

  useEffect(() => {
    setPeerId(getPersistentPeerId());
    return () => {
      managerRef.current?.close();
      clientRef.current?.close();
    };
  }, []);

  useEffect(() => { filesRef.current = files; }, [files]);
  useEffect(() => { peersRef.current = peers; }, [peers]);

  const updateFiles = (update: (current: BoardFileRecord[]) => BoardFileRecord[]) => {
    setFiles((current) => {
      const next = update(current);
      filesRef.current = next;
      return next;
    });
  };

  const handleReceived = async (sourcePeerId: string, received: ReceivedFile) => {
    try {
      const boardId = boardIdRef.current;
      if (!boardId) throw new Error("The local drop is no longer active.");
      const fileId = received.boardFileId;
      if (!fileId) throw new Error("Received file is not associated with a board entry.");
      const expected = filesRef.current.find((file) => file.id === fileId);
      if (!expected) throw new Error("This file was removed from the shared board before the transfer completed.");
      await storeReceivedBoardFile(boardId, received, expected.sha256);
      clientRef.current?.advertiseReplica(fileId);
      const saved = await getStoredBoardFile(boardId, fileId);
      const bulkReceiver = bulkReceiversRef.current.get(fileId);
      if (bulkReceiver) {
        bulkReceiversRef.current.delete(fileId);
        bulkReceiver(saved.file);
      } else {
        const downloadUrl = URL.createObjectURL(saved.file);
        const anchor = document.createElement("a");
        anchor.href = downloadUrl;
        anchor.download = saved.record.name;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 60_000);
        setStatus(`Downloaded ${received.name}`);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not store the received board file.");
    } finally {
      setBusyFiles((current) => current.filter((id) => id !== received.boardFileId));
    }
    void sourcePeerId;
  };

  const askToAccept = (_sourcePeerId: string, offer: IncomingFileOffer) => {
    if (offer.fileId && expectedRequestsRef.current.has(offer.fileId)) {
      expectedRequestsRef.current.delete(offer.fileId);
      return Promise.resolve(true);
    }
    return Promise.resolve(false);
  };

  const handleBoardEvent = (event: BoardEvent) => {
    managerRef.current?.handleBoardEvent(event);
    switch (event.type) {
      case "board-joined": {
        const joinedPeers = Array.isArray(event.peers) ? event.peers as BoardPeer[] : [];
        const joinedFiles = Array.isArray(event.files) ? event.files as BoardFileRecord[] : [];
        const tombstones = Array.isArray(event.tombstones)
          ? event.tombstones as Array<{ fileId: string; version: number; deletedAt: number; deletedBy: string }>
          : [];
        setPeers(joinedPeers);
        setFiles(joinedFiles);
        peersRef.current = joinedPeers;
        filesRef.current = joinedFiles;
        const boardId = boardIdRef.current;
        if (boardId) {
          void (async () => {
            const generation = Number(event.generation ?? 0);
            const generationKey = `blitz-share:drop-generation:${boardId}`;
            const previousGeneration = localStorage.getItem(generationKey);
            const epochKey = `blitz-share:drop-epoch:${boardId}`;
            const previousEpoch = localStorage.getItem(epochKey);
            const currentEpoch = String(event.dropEpoch ?? "");
            if ((previousGeneration !== null && previousGeneration !== String(generation)) ||
                (previousEpoch !== null && currentEpoch && previousEpoch !== currentEpoch)) {
              await clearBoardData(boardId);
              setFiles([]);
            }
            localStorage.setItem(generationKey, String(generation));
            if (currentEpoch) localStorage.setItem(epochKey, currentEpoch);
            await storeBoardTombstones(boardId, tombstones);
            await storeBoardCatalogue(boardId, joinedFiles);
            const durableTombstones = await listBoardTombstones(boardId);
            const durableCatalogue = await listBoardCatalogue(boardId);
            clientRef.current?.restoreTombstones(durableTombstones);
            const deleted = new Set(durableTombstones.map((item) => item.fileId));
            const mergedCatalogue = new Map<string, BoardFileRecord>();
            for (const file of joinedFiles) {
              if (!deleted.has(file.id)) mergedCatalogue.set(file.id, file);
            }
            for (const file of durableCatalogue) {
              if (!deleted.has(file.id) && !mergedCatalogue.has(file.id)) {
                // A browser-persisted record restores metadata only; no old replica claim is trusted.
                mergedCatalogue.set(file.id, { ...file, replicaPeerIds: [] });
              }
            }
            const localPeerId = getPersistentPeerId();
            const restoredFiles = [...mergedCatalogue.values()];
            updateFiles(() => restoredFiles);
            clientRef.current?.restoreCatalogue(restoredFiles);
            const localFiles = await listStoredBoardFiles(boardId);
            const localFileIds = new Set(localFiles.map((file) => file.id));
            const replicaUpdates: Array<{ fileId: string; available: boolean }> = [];
            for (const remote of restoredFiles) {
              if (remote.replicaPeerIds.includes(localPeerId) && !localFileIds.has(remote.id)) {
                replicaUpdates.push({ fileId: remote.id, available: false });
              }
            }
            const filesToPublish = [];
            for (const local of localFiles) {
              if (deleted.has(local.id)) {
                await deleteStoredBoardFile(boardId, local.id).catch(() => undefined);
                continue;
              }
              const remote = restoredFiles.find((item) => item.id === local.id);
              if (!remote) filesToPublish.push(local);
              else if (!remote.replicaPeerIds.includes(localPeerId)) {
                replicaUpdates.push({ fileId: local.id, available: true });
              }
            }
            clientRef.current?.syncReplicas(replicaUpdates);
            clientRef.current?.publishFiles(filesToPublish);
            // Replicate each newly joined device's missing files while an online source still exists.
            for (const remote of restoredFiles) {
              if (!localFileIds.has(remote.id)) void replicateFileIfNeeded(remote);
            }
          })().catch((cause) => setError(cause instanceof Error ? cause.message : "Could not reconcile durable board metadata."));
        }
        setStatus("Connected to local drop");
        break;
      }
      case "drop-cleared": {
        const boardId = boardIdRef.current;
        const generation = String(Number(event.generation ?? 0));
        if (boardId) {
          localStorage.setItem(`blitz-share:drop-generation:${boardId}`, generation);
          void clearBoardData(boardId).catch((cause) => setError(cause instanceof Error ? cause.message : "Could not clear expired local files."));
        }
        updateFiles(() => []);
        setStatus("Drop automatically cleared after 10 minutes of inactivity.");
        break;
      }
      case "peer-joined": {
        const peer = event.peer as BoardPeer | undefined;
        if (peer?.id) {
          setPeers((current) => current.some((item) => item.id === peer.id) ? current : [...current, peer]);
        }
        break;
      }
      case "peer-left":
        if (typeof event.peerId === "string") {
          setPeers((current) => current.filter((item) => item.id !== event.peerId));
        }
        break;
      case "file-added":
      case "file-updated": {
        const file = event.file as BoardFileRecord | undefined;
        if (file?.id) {
          updateFiles((current) => current.some((item) => item.id === file.id)
            ? current.map((item) => item.id === file.id ? file : item)
            : [...current, file]);
          const boardId = boardIdRef.current;
          if (boardId) void storeBoardCatalogue(boardId, [file]).catch((cause) =>
            setError(cause instanceof Error ? cause.message : "Could not persist board catalogue metadata."));
          void replicateFileIfNeeded(file);
        }
        break;
      }
      case "file-published": {
        const file = event.file as BoardFileRecord | undefined;
        if (file?.id) {
          updateFiles((current) => current.some((item) => item.id === file.id)
            ? current.map((item) => item.id === file.id ? file : item)
            : [...current, file]);
          const boardId = boardIdRef.current;
          if (boardId) void storeBoardCatalogue(boardId, [file]).catch((cause) =>
            setError(cause instanceof Error ? cause.message : "Could not persist board catalogue metadata."));
        }
        break;
      }
      case "catalogue-snapshot":
        if (Array.isArray(event.files)) {
          const snapshot = event.files as BoardFileRecord[];
          setFiles(snapshot);
          const boardId = boardIdRef.current;
          if (boardId) void storeBoardCatalogue(boardId, snapshot).catch((cause) =>
            setError(cause instanceof Error ? cause.message : "Could not persist board catalogue metadata."));
        }
        break;
      case "file-removed": {
        const tombstone = event.tombstone as { fileId?: string; version?: number; deletedAt?: number; deletedBy?: string } | undefined;
        if (tombstone?.fileId && typeof tombstone.version === "number" &&
            typeof tombstone.deletedAt === "number" && typeof tombstone.deletedBy === "string") {
          updateFiles((current) => current.filter((item) => item.id !== tombstone.fileId));
          const boardId = boardIdRef.current;
          if (boardId) {
            void storeBoardTombstones(boardId, [tombstone as {
              fileId: string; version: number; deletedAt: number; deletedBy: string
            }]).then(() => deleteStoredBoardFile(boardId, tombstone.fileId!).catch(() => undefined))
              .catch((cause) => setError(cause instanceof Error ? cause.message : "Could not persist the board deletion."));
          }
        }
        break;
      }
      default:
        break;
    }
  };

  useEffect(() => {
    const warmupTimer = window.setInterval(() => {
      void warmSignalingService().catch(() => undefined);
    }, 8 * 60_000);
    setStatus("Connecting to local drop…");
    // Wake Render in parallel; never make a healthy WebSocket wait for HTTP warm-up.
    void warmSignalingService().catch(() => undefined);
    void connect().catch(() => undefined);
    return () => {
      window.clearInterval(warmupTimer);
    };
    // This is a one-time automatic connection on page entry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const connect = async (force = false): Promise<void> => {
    if (connectionPromiseRef.current) return connectionPromiseRef.current;
    if (force && Date.now() - lastForcedReconnectAtRef.current < 5_000 && clientRef.current?.isConnected()) {
      setConnected(true);
      return;
    }
    if (!force && clientRef.current?.isConnected()) {
      setConnected(true);
      return;
    }
    if (force) lastForcedReconnectAtRef.current = Date.now();

    const attempt = (async () => {
      setError("");
      // Keep the upload input mounted while a native mobile picker is returning.
      // The old socket is replaced below; the status still shows reconnection.
      if (!force) setConnected(false);
      setStatus("Connecting to local drop…");
      // Warm-up is deliberately non-blocking; the WebSocket can connect immediately.
      void warmSignalingService().catch(() => undefined);

      // A mobile browser may suspend the page while its file picker is open.
      // Replace any stale socket/peer manager before attempting to rejoin.
      managerRef.current?.close();
      clientRef.current?.close();

      const client = new DistributedBoardClient({
        boardId: ANONYMOUS_DROP_ID,
        boardToken: ANONYMOUS_DROP_TOKEN,
        dropMode: true,
        name: "Device",
        onEvent: handleBoardEvent,
        onStatus: (value) => {
          setStatus(value);
          if (value.startsWith("Local drop connection closed")) setConnected(false);
        },
        onError: setError
      });
      boardIdRef.current = ANONYMOUS_DROP_ID;
      clientRef.current = client;
      const manager = new BoardPeerManager({
        boardId: ANONYMOUS_DROP_ID,
        boardToken: ANONYMOUS_DROP_TOKEN,
        client,
        onStatus: () => undefined,
        onProgress: () => {
          const now = Date.now();
          if (now - lastActivitySignalRef.current >= 30_000) {
            lastActivitySignalRef.current = now;
            try { client.activity(); } catch { /* The signaling socket may close during a transfer. */ }
          }
        },
        onReceived: (id, file) => { void handleReceived(id, file); },
        onIncomingOffer: askToAccept,
        onError: setError
      });
      managerRef.current = manager;
      try {
        await client.connect();
        if (clientRef.current !== client) return;
        setConnected(true);
        setPeerId(getPersistentPeerId());
      } catch (cause) {
        setConnected(false);
        manager.close();
        client.close();
        if (clientRef.current === client) {
          managerRef.current = null;
          clientRef.current = null;
        }
        setError(cause instanceof Error ? cause.message : "Could not connect to the local drop.");
        throw cause;
      }
    })();

    connectionPromiseRef.current = attempt;
    try {
      await attempt;
    } finally {
      if (connectionPromiseRef.current === attempt) connectionPromiseRef.current = null;
    }
  };

  useEffect(() => {
    let wasHidden = false;
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        wasHidden = true;
        return;
      }
      if (document.visibilityState === "visible" && wasHidden) {
        wasHidden = false;
        // A mobile file picker can leave a half-open WebSocket behind. Force a
        // new server-side join instead of trusting readyState === OPEN.
        void connect(true).catch(() => undefined);
      }
    };
    const onFocus = () => {
      if (!clientRef.current?.isConnected() && !connectionPromiseRef.current) {
        void connect().catch(() => undefined);
      }
    };
    const onOnline = () => {
      if (!clientRef.current?.isConnected()) void connect(true).catch(() => undefined);
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onOnline);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onOnline);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);


  const uploadFiles = async (selected: File[] | null, fromFilePicker = false) => {
    if (!selected?.length) return;
    setUploading(true);
    setError("");
    let activityTimer: number | null = null;
    try {
      // Android/iOS may suspend the WebSocket while the native file picker is open.
      // Rejoin before touching the signaling socket or storing/publishing the files.
      const resumedAfterPicker = fromFilePicker &&
        lastForcedReconnectAtRef.current >= filePickerOpenedAtRef.current &&
        clientRef.current?.isConnected();
      if (fromFilePicker && !resumedAfterPicker) await connect(true);
      else if (!clientRef.current?.isConnected()) await connect();
      const boardId = boardIdRef.current;
      const client = clientRef.current;
      if (!boardId || !client?.isConnected()) {
        throw new Error("Could not reconnect to the local drop. Please try uploading again.");
      }

      client.activity();
      activityTimer = window.setInterval(() => {
        try { client.activity(); } catch { /* The socket may close while the file is being stored. */ }
      }, 60_000);

      const batch = Array.from(selected);
      const storedFiles = [];
      for (let index = 0; index < batch.length; index += 1) {
        const file = batch[index];
        setUploadProgress(`Storing ${index + 1}/${batch.length}: ${file.name}`);
        storedFiles.push(await storeBoardFile(boardId, file));
      }
      client.publishFiles(storedFiles);
      setUploadProgress(`Added ${storedFiles.length} file(s) to the drop.`);
      window.setTimeout(() => setUploadProgress(""), 2_500);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not upload these files to the board.");
    } finally {
      if (activityTimer !== null) window.clearInterval(activityTimer);
      setUploading(false);
    }
  };

  const downloadFile = async (file: BoardFileRecord) => {
    setError("");
    clientRef.current?.activity();
    setBusyFiles((current) => current.includes(file.id) ? current : [...current, file.id]);
    try {
      const local = await getStoredBoardFile(boardIdRef.current, file.id).catch(() => null);
      if (!local && file.replicaPeerIds.includes(getPersistentPeerId())) {
        clientRef.current?.withdrawReplica(file.id);
      }
      if (local) {
        const url = URL.createObjectURL(local.file);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = file.name;
        anchor.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
        setBusyFiles((current) => current.filter((id) => id !== file.id));
        return;
      }
      const source = peersRef.current.find((peer) => peer.id !== peerId && file.replicaPeerIds.includes(peer.id));
      if (!source) throw new Error("No online peer currently has a verified copy of this file.");
      expectedRequestsRef.current.add(file.id);
      await managerRef.current?.requestFile(source.id, source.name, file.id);
      setStatus(`Requesting ${file.name} from ${source.name}…`);
    } catch (cause) {
      expectedRequestsRef.current.delete(file.id);
      setBusyFiles((current) => current.filter((id) => id !== file.id));
      setError(cause instanceof Error ? cause.message : "Could not download this file.");
    }
  };

  const waitForBulkFile = (file: BoardFileRecord): Promise<File> => {
    const existing = bulkPromisesRef.current.get(file.id);
    if (existing) return existing;
    const promise = new Promise<File>((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        bulkReceiversRef.current.delete(file.id);
        bulkPromisesRef.current.delete(file.id);
        expectedRequestsRef.current.delete(file.id);
        reject(new Error(`Timed out while downloading ${file.name}.`));
      }, 180_000);
      bulkReceiversRef.current.set(file.id, (received) => {
        window.clearTimeout(timeout);
        bulkReceiversRef.current.delete(file.id);
        bulkPromisesRef.current.delete(file.id);
        resolve(received);
      });
    });
    bulkPromisesRef.current.set(file.id, promise);
    return promise;
  };

  const replicatingRef = useRef(new Set<string>());

  const replicateFileIfNeeded = async (file: BoardFileRecord) => {
    if (replicatingRef.current.has(file.id)) return;
    const boardId = boardIdRef.current;
    if (!boardId || !managerRef.current) return;
    const local = await getStoredBoardFile(boardId, file.id).catch(() => null);
    if (local) return;
    const source = peersRef.current.find((peer) =>
      peer.id !== peerId && file.replicaPeerIds.includes(peer.id)
    );
    if (!source) return;
    replicatingRef.current.add(file.id);
    const received = waitForBulkFile(file);
    void received.catch(() => undefined);
    expectedRequestsRef.current.add(file.id);
    try {
      await managerRef.current.requestFile(source.id, source.name, file.id);
      await received;
    } catch (cause) {
      bulkReceiversRef.current.delete(file.id);
      bulkPromisesRef.current.delete(file.id);
      expectedRequestsRef.current.delete(file.id);
      setError(cause instanceof Error ? cause.message : `Could not replicate ${file.name} to this device.`);
    } finally {
      replicatingRef.current.delete(file.id);
    }
  };

  const downloadAll = async () => {
    if (!files.length || downloadingAll) return;
    setDownloadingAll(true);
    setError("");
    clientRef.current?.activity();
    const entries: Array<{ name: string; file: File }> = [];
    try {
      for (let index = 0; index < files.length; index += 1) {
        const item = files[index];
        let local = await getStoredBoardFile(boardIdRef.current, item.id).catch(() => null);
        if (!local) {
          const source = peersRef.current.find((peer) => peer.id !== peerId && item.replicaPeerIds.includes(peer.id));
          if (!source || !managerRef.current) {
            throw new Error(`"${item.name}" is unavailable because no online device has a verified copy.`);
          }
          const received = waitForBulkFile(item);
          void received.catch(() => undefined);
          if (!replicatingRef.current.has(item.id)) {
            expectedRequestsRef.current.add(item.id);
            await managerRef.current.requestFile(source.id, source.name, item.id);
          }
          await received;
          local = await getStoredBoardFile(boardIdRef.current, item.id);
        }
        entries.push({ name: local.record.name, file: local.file });
      }
      const archive = await createZipBlob(entries);
      const url = URL.createObjectURL(archive);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `blitz-share-${new Date().toISOString().slice(0, 10)}.zip`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setStatus(`Downloaded ${entries.length} files as ZIP`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create the ZIP archive.");
    } finally {
      for (const item of files) {
        bulkReceiversRef.current.delete(item.id);
        bulkPromisesRef.current.delete(item.id);
      }
      setDownloadingAll(false);
    }
  };

  const removeFile = (file: BoardFileRecord) => {
    if (!clientRef.current) return;
    clientRef.current.activity();
    clientRef.current.removeFile(file.id);
  };

  const isConnected = connected;
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-5xl flex-col px-5 py-7 sm:px-8">
      <header className="flex items-center justify-between border-b border-white/10 pb-6">
        <Link href="/" className="flex items-center gap-2 text-sm text-slate-400 hover:text-white"><ArrowLeft size={16} /> Blitz Share</Link>
        <span className="flex items-center gap-2 text-xs text-slate-400"><span className={`size-2 rounded-full ${isConnected ? "bg-lime-300" : "bg-slate-500"}`} />{status}</span>
      </header>

      <section className="mx-auto w-full max-w-3xl flex-1 py-10">
        <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-lime-300/20 bg-lime-300/[0.07] px-4 py-2 text-xs font-medium text-lime-200"><Wifi size={14} /> Local Wi-Fi · automatic drop</div>
        <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">Drop files. <span className="text-lime-300">Share instantly.</span></h1>
        <p className="mt-4 max-w-2xl text-sm leading-6 text-slate-400">Devices on the same public network automatically see this drop. Upload, download, or delete files — no accounts, names, rooms, or invitations.</p>

        {!isConnected ? (
          <div className="mt-8 rounded-3xl border border-white/10 bg-white/[0.025] p-8 text-center text-sm text-slate-400">Connecting to your local network drop…</div>
        ) : (
          <div className="mt-8 space-y-5">
            <div className="rounded-2xl border border-dashed border-white/15 bg-white/[0.025] p-5" onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); void uploadFiles(Array.from(event.dataTransfer.files)); }}>
              <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-semibold">Shared drop</h2><p className="mt-1 text-xs text-slate-500">Anyone on this network can add, download, or remove files.</p></div>
                <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => void downloadAll()} disabled={!files.length || downloadingAll} className="inline-flex items-center gap-2 rounded-xl border border-white/10 px-4 py-2.5 text-xs font-semibold text-slate-200 hover:bg-white/5 disabled:opacity-40">
                  <Archive size={15} /> Download all
                </button>
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-lime-300 px-4 py-2.5 text-xs font-semibold text-slate-950">
                  <FilePlus2 size={15} /> Upload files
                  <input type="file" multiple className="sr-only" disabled={uploading} onClick={() => { filePickerOpenedAtRef.current = Date.now(); }} onChange={(event) => { const list = event.currentTarget.files ? Array.from(event.currentTarget.files) : []; event.currentTarget.value = ""; void uploadFiles(list, true); }} />
                </label>
                </div>
              </div>
              {uploadProgress && <p className="mt-3 flex items-center gap-2 text-xs text-lime-200"><LoaderCircle size={14} className="animate-spin" />{uploadProgress}</p>}
              {files.length === 0 ? <div className="mt-5 rounded-xl border border-dashed border-white/10 p-8 text-center text-sm text-slate-500">Nothing here yet. Drop a file to share it with this network.</div> : (
                <div className="mt-4 divide-y divide-white/10">
                  {files.map((file) => {
                    const canDownload = file.replicaPeerIds.includes(peerId) || peers.some((peer) => file.replicaPeerIds.includes(peer.id));
                    return <div key={file.id} className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center">
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-white/[0.05] text-slate-300"><FileIcon size={18} /></span>
                        <div className="min-w-0"><p className="truncate text-sm font-medium text-slate-100">{file.name}</p><p className="mt-1 text-xs text-slate-500">{formatSize(file.size)}{canDownload ? "" : " · temporarily unavailable"}</p></div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <button onClick={() => void downloadFile(file)} disabled={busyFiles.includes(file.id) || !canDownload} aria-label={`Download ${file.name}`} className="rounded-lg border border-white/10 p-2.5 text-slate-300 hover:bg-white/5 disabled:opacity-40"><Download size={15} /></button>
                        <button onClick={() => removeFile(file)} aria-label={`Remove ${file.name}`} className="rounded-lg border border-red-400/20 p-2.5 text-red-200 hover:bg-red-400/10"><Trash2 size={15} /></button>
                      </div>
                    </div>;
                  })}
                </div>
              )}
            </div>

          </div>
        )}

        {error && <div role="alert" className="mt-5 rounded-xl border border-red-400/20 bg-red-400/[0.06] px-4 py-3 text-sm text-red-200">{error}</div>}
        <div className="mt-8 rounded-xl border border-amber-300/15 bg-amber-300/[0.04] p-4 text-xs leading-5 text-amber-100/80">File contents stay in browser-local storage and transfer directly between devices. Files remain while at least one device is connected. After the last device leaves, the drop clears in 10 minutes.</div>
      </section>
    </main>
  );
}

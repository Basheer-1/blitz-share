"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft, Check, Copy, Download, File as FileIcon, FilePlus2,
  HardDrive, LoaderCircle, Trash2, Users, Wifi, X
} from "lucide-react";
import {
  createBoardInvitation, DistributedBoardClient, getBoardInviteUrl,
  getPersistentPeerId, readBoardInvitation, type BoardEvent, type BoardFileRecord,
  type BoardPeer
} from "@/lib/distributed-board";
import { BoardPeerManager } from "@/lib/board-peer-manager";
import {
  deleteStoredBoardFile, getStoredBoardFile, listBoardCatalogue, listBoardTombstones,
  listStoredBoardFiles, storeBoardCatalogue, storeBoardFile, storeBoardTombstones,
  storeReceivedBoardFile
} from "@/lib/board-storage";
import type { IncomingFileOffer, ReceivedFile } from "@/lib/p2p";

type PendingOffer = {
  id: string;
  peerName: string;
  offer: IncomingFileOffer;
  resolve: (accepted: boolean) => void;
};

const formatSize = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

export default function DistributedBoardPage() {
  const clientRef = useRef<DistributedBoardClient | null>(null);
  const managerRef = useRef<BoardPeerManager | null>(null);
  const filesRef = useRef<BoardFileRecord[]>([]);
  const boardIdRef = useRef("");
  const peersRef = useRef<BoardPeer[]>([]);
  const expectedRequestsRef = useRef(new Set<string>());
  const pendingOfferRef = useRef<PendingOffer | null>(null);
  const replicationAttemptsRef = useRef(new Set<string>());
  const replicationInFlightRef = useRef(new Set<string>());
  const [invitation, setInvitation] = useState<ReturnType<typeof readBoardInvitation>>(null);
  const [inviteUrl, setInviteUrl] = useState("");
  const [name, setName] = useState("");
  const [peerId, setPeerId] = useState("");
  const [peers, setPeers] = useState<BoardPeer[]>([]);
  const [files, setFiles] = useState<BoardFileRecord[]>([]);
  const [status, setStatus] = useState("Not connected");
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState("");
  const [copied, setCopied] = useState(false);
  const [pendingOffer, setPendingOffer] = useState<PendingOffer | null>(null);
  const [peerStatuses, setPeerStatuses] = useState<Record<string, string>>({});
  const [busyFiles, setBusyFiles] = useState<string[]>([]);

  useEffect(() => {
    setInvitation(readBoardInvitation());
    setPeerId(getPersistentPeerId());
    setName(localStorage.getItem("blitz-share:board-display-name") ?? "");
    return () => {
      managerRef.current?.close();
      clientRef.current?.close();
      pendingOfferRef.current?.resolve(false);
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
      if (!boardId) throw new Error("The shared board is no longer active.");
      const fileId = received.boardFileId;
      if (!fileId) throw new Error("Received file is not associated with a board entry.");
      const expected = filesRef.current.find((file) => file.id === fileId);
      if (!expected) throw new Error("This file was removed from the shared board before the transfer completed.");
      await storeReceivedBoardFile(boardId, received, expected.sha256);
      clientRef.current?.advertiseReplica(fileId);
      setStatus(`Verified and stored ${received.name}`);
      window.setTimeout(() => { for (const peer of peersRef.current) void replicateToPeer(peer); }, 1_200);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not store the received board file.");
    } finally {
      setBusyFiles((current) => current.filter((id) => id !== received.boardFileId));
    }
    void sourcePeerId;
  };

  const askToAccept = (sourcePeerId: string, offer: IncomingFileOffer) => {
    const peerName = peersRef.current.find((peer) => peer.id === sourcePeerId)?.name ?? "Another participant";
    if (offer.fileId && expectedRequestsRef.current.has(offer.fileId)) {
      expectedRequestsRef.current.delete(offer.fileId);
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      const pending = { id: crypto.randomUUID(), peerName, offer, resolve };
      pendingOfferRef.current = pending;
      setPendingOffer(pending);
    });
  };

  const replicateToPeer = async (peer: BoardPeer) => {
    const boardId = boardIdRef.current;
    if (!boardId || peer.id === getPersistentPeerId() || !managerRef.current) return;
    try {
      const localFiles = await listStoredBoardFiles(boardId);
      const localFileIds = new Set(localFiles.map((file) => file.id));
      const staleClaims = filesRef.current
        .filter((file) => file.replicaPeerIds.includes(getPersistentPeerId()) && !localFileIds.has(file.id))
        .map((file) => ({ fileId: file.id, available: false }));
      if (staleClaims.length) clientRef.current?.syncReplicas(staleClaims);
      for (const local of localFiles) {
        const published = filesRef.current.find((file) => file.id === local.id);
        if (!published || published.replicaPeerIds.length >= 2 ||
            published.replicaPeerIds.includes(peer.id) || peer.storageBytes < local.size ||
            replicationInFlightRef.current.has(local.id)) continue;
        const attemptKey = `${local.id}:${peer.id}`;
        if (replicationAttemptsRef.current.has(attemptKey)) continue;
        replicationAttemptsRef.current.add(attemptKey);
        replicationInFlightRef.current.add(local.id);
        try {
          const stored = await getStoredBoardFile(boardId, local.id);
          await managerRef.current?.sendFile(peer.id, peer.name, stored.file, local.id);
          const confirmationDeadline = Date.now() + 30_000;
          while (Date.now() < confirmationDeadline) {
            const current = filesRef.current.find((file) => file.id === local.id);
            if (current?.replicaPeerIds.includes(peer.id)) break;
            await new Promise((resolve) => window.setTimeout(resolve, 250));
          }
          if (!filesRef.current.find((file) => file.id === local.id)?.replicaPeerIds.includes(peer.id)) {
            throw new Error(`${peer.name} received the transfer but did not confirm a verified local replica.`);
          }
        } catch (cause) {
          replicationAttemptsRef.current.delete(attemptKey);
          setError(cause instanceof Error ? cause.message : `Could not replicate ${local.name}.`);
        } finally {
          replicationInFlightRef.current.delete(local.id);
        }
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not inspect local replicas.");
    }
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
          })().catch((cause) => setError(cause instanceof Error ? cause.message : "Could not reconcile durable board metadata."));
        }
        setStatus("Connected to shared board");
        break;
      }
      case "peer-joined": {
        const peer = event.peer as BoardPeer | undefined;
        if (peer?.id) {
          setPeers((current) => current.some((item) => item.id === peer.id) ? current : [...current, peer]);
          setStatus(`${peer.name} joined the board`);
          window.setTimeout(() => { void replicateToPeer(peer); }, 700);
        }
        break;
      }
      case "peer-left":
        if (typeof event.peerId === "string") {
          for (const attempt of replicationAttemptsRef.current) {
            if (attempt.endsWith(`:${event.peerId}`)) replicationAttemptsRef.current.delete(attempt);
          }
          setPeers((current) => current.filter((item) => item.id !== event.peerId));
          window.setTimeout(() => { for (const peer of peersRef.current) void replicateToPeer(peer); }, 700);
        }
        break;
      case "file-added":
      case "file-updated": {
        const file = event.file as BoardFileRecord | undefined;
        if (file?.id) {
          for (const attempt of replicationAttemptsRef.current) {
            const [attemptFileId, attemptPeerId] = attempt.split(":");
            if (attemptFileId === file.id && !file.replicaPeerIds.includes(attemptPeerId)) {
              replicationAttemptsRef.current.delete(attempt);
            }
          }
          updateFiles((current) => current.some((item) => item.id === file.id)
            ? current.map((item) => item.id === file.id ? file : item)
            : [...current, file]);
          const boardId = boardIdRef.current;
          if (boardId) void storeBoardCatalogue(boardId, [file]).catch((cause) =>
            setError(cause instanceof Error ? cause.message : "Could not persist board catalogue metadata."));
          window.setTimeout(() => { for (const peer of peersRef.current) void replicateToPeer(peer); }, 900);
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
          for (const attempt of replicationAttemptsRef.current) {
            if (attempt.startsWith(`${tombstone.fileId}:`)) replicationAttemptsRef.current.delete(attempt);
          }
          replicationInFlightRef.current.delete(tombstone.fileId);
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

  const connect = async (board: NonNullable<typeof invitation>, displayName: string) => {
    setError("");
    setStatus("Connecting to shared board…");
    localStorage.setItem("blitz-share:board-display-name", displayName.trim());
    const client = new DistributedBoardClient({
      boardId: board.boardId,
      boardToken: board.boardToken,
      name: displayName.trim(),
      onEvent: handleBoardEvent,
      onStatus: (value) => {
        setStatus(value);
        if (value.startsWith("Board connection closed")) setConnected(false);
      },
      onError: setError
    });
    boardIdRef.current = board.boardId;
    clientRef.current = client;
    const manager = new BoardPeerManager({
      boardId: board.boardId,
      boardToken: board.boardToken,
      client,
      onStatus: (id, value) => setPeerStatuses((current) => ({ ...current, [id]: value })),
      onProgress: (id, progress) => setPeerStatuses((current) => ({ ...current, [id]: progress ? `${progress.direction}: ${Math.round(progress.sent / Math.max(1, progress.total) * 100)}%` : current[id] ?? "Connected" })),
      onReceived: (id, file) => { void handleReceived(id, file); },
      onIncomingOffer: askToAccept,
      onError: setError
    });
    managerRef.current = manager;
    try {
      await client.connect();
      setConnected(true);
      setPeerId(getPersistentPeerId());
      setInviteUrl(getBoardInviteUrl(board.boardId, board.boardToken));
    } catch (cause) {
      setConnected(false);
      manager.close();
      client.close();
      managerRef.current = null;
      clientRef.current = null;
      setError(cause instanceof Error ? cause.message : "Could not join this board.");
    }
  };

  const createBoard = async () => {
    const board = createBoardInvitation();
    const next = { boardId: board.boardId, boardToken: board.boardToken };
    const url = getBoardInviteUrl(next.boardId, next.boardToken);
    window.history.replaceState({}, "", url);
    setInvitation(next);
    await connect(next, name);
  };

  const joinBoard = async () => {
    if (!invitation) return;
    await connect(invitation, name);
  };

  const disconnect = () => {
    setConnected(false);
    managerRef.current?.close();
    managerRef.current = null;
    boardIdRef.current = "";
    clientRef.current?.close();
    clientRef.current = null;
    setPeers([]);
    setFiles([]);
    setInviteUrl("");
    setStatus("Disconnected");
  };

  const uploadFiles = async (selected: File[] | null) => {
    if (!selected?.length) return;
    const boardId = boardIdRef.current;
    const client = clientRef.current;
    if (!boardId || !client) {
      setError("Connect to a shared board before uploading files.");
      return;
    }
    setUploading(true);
    setError("");
    const batch = Array.from(selected);
    try {
      const storedFiles = [];
      for (let index = 0; index < batch.length; index += 1) {
        const file = batch[index];
        setUploadProgress(`Storing ${index + 1}/${batch.length}: ${file.name}`);
        storedFiles.push(await storeBoardFile(boardId, file));
      }
      client.publishFiles(storedFiles);
      setUploadProgress(`Published ${storedFiles.length} file(s) · attempting verified second copies…`);
      window.setTimeout(() => { for (const peer of peersRef.current) void replicateToPeer(peer); }, 800);
      window.setTimeout(() => setUploadProgress(""), 2_500);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not upload these files to the board.");
    } finally {
      setUploading(false);
    }
  };

  const downloadFile = async (file: BoardFileRecord) => {
    setError("");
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

  const removeFile = (file: BoardFileRecord) => {
    if (!clientRef.current) return;
    clientRef.current.removeFile(file.id);
  };

  const resolveOffer = (accepted: boolean) => {
    pendingOfferRef.current?.resolve(accepted);
    pendingOfferRef.current = null;
    setPendingOffer(null);
  };

  const copyInvite = async () => {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setError("Clipboard access was blocked. Copy the board link manually.");
    }
  };

  const isConnected = connected;
  const onlineReplicaCount = (file: BoardFileRecord) =>
    file.replicaPeerIds.filter((id) => id === peerId || peers.some((peer) => peer.id === id)).length;

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-5xl flex-col px-5 py-7 sm:px-8">
      <header className="flex items-center justify-between border-b border-white/10 pb-6">
        <Link href="/" className="flex items-center gap-2 text-sm text-slate-400 hover:text-white"><ArrowLeft size={16} /> Internet Sharing</Link>
        <span className="flex items-center gap-2 text-xs text-slate-400"><span className={`size-2 rounded-full ${isConnected ? "bg-lime-300" : "bg-slate-500"}`} />{status}</span>
      </header>

      <section className="mx-auto w-full max-w-3xl flex-1 py-10">
        <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-lime-300/20 bg-lime-300/[0.07] px-4 py-2 text-xs font-medium text-lime-200"><Wifi size={14} /> Shared network board</div>
        <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">Everyone <span className="text-lime-300">shares.</span></h1>
        <p className="mt-4 max-w-2xl text-sm leading-6 text-slate-400">One shared file board for everyone with the link. Anyone can upload, download, or remove files. Browsers keep local copies and exchange file data directly with peers.</p>

        {!isConnected ? (
          <div className="mt-8 rounded-3xl border border-white/10 bg-white/[0.025] p-6 sm:p-8">
            <label htmlFor="board-name" className="text-sm font-medium text-slate-300">Your display name</label>
            <input id="board-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={48} placeholder="e.g. Basheer's laptop" className="mt-2 w-full rounded-xl border border-white/10 bg-black/30 px-4 py-3 text-sm outline-none focus:border-lime-300/50" />
            {invitation ? (
              <>
                <p className="mt-5 text-sm text-slate-300">You have a shared board invitation.</p>
                <button onClick={() => void joinBoard()} disabled={!name.trim()} className="mt-4 w-full rounded-xl bg-lime-300 px-5 py-3 text-sm font-semibold text-slate-950 disabled:opacity-40">Join shared board</button>
              </>
            ) : (
              <button onClick={() => void createBoard()} disabled={!name.trim()} className="mt-4 w-full rounded-xl bg-lime-300 px-5 py-3 text-sm font-semibold text-slate-950 disabled:opacity-40">Create shared board</button>
            )}
          </div>
        ) : (
          <div className="mt-8 space-y-5">
            <div className="rounded-2xl border border-lime-300/20 bg-lime-300/[0.05] p-5">
              <div className="flex items-center justify-between gap-3">
                <div><p className="text-sm font-semibold text-lime-100">Board invitation</p><p className="mt-1 text-xs text-slate-400">Share this link with everyone on the same Wi-Fi.</p></div>
                <button onClick={() => void copyInvite()} className="flex shrink-0 items-center gap-2 rounded-lg border border-lime-300/25 px-3 py-2 text-xs text-lime-100"><Copy size={14} />{copied ? "Copied" : "Copy link"}</button>
              </div>
              <p className="mt-3 break-all rounded-xl border border-white/10 bg-black/20 p-3 text-xs text-slate-300">{inviteUrl}</p>
            </div>

            <div className="rounded-2xl border border-white/10 bg-white/[0.025] p-5">
              <div className="flex items-center justify-between gap-3"><div><h2 className="font-semibold">Shared files</h2><p className="mt-1 text-xs text-slate-500">Visible to every connected board participant.</p></div>
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-lime-300 px-4 py-2.5 text-xs font-semibold text-slate-950">
                  <FilePlus2 size={15} /> Upload files
                  <input type="file" multiple className="sr-only" disabled={uploading} onChange={(event) => { const list = event.currentTarget.files ? Array.from(event.currentTarget.files) : []; event.currentTarget.value = ""; void uploadFiles(list); }} />
                </label>
              </div>
              {uploadProgress && <p className="mt-3 flex items-center gap-2 text-xs text-lime-200"><LoaderCircle size={14} className="animate-spin" />{uploadProgress}</p>}
              {files.length === 0 ? <div className="mt-5 rounded-xl border border-dashed border-white/10 p-8 text-center text-sm text-slate-500">No files yet. Upload the first file to this board.</div> : (
                <div className="mt-4 divide-y divide-white/10">
                  {files.map((file) => {
                    const local = file.replicaPeerIds.includes(peerId);
                    const onlineCopies = onlineReplicaCount(file);
                    const source = peers.find((peer) => file.replicaPeerIds.includes(peer.id));
                    return <div key={file.id} className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center">
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-white/[0.05] text-slate-300"><FileIcon size={18} /></span>
                        <div className="min-w-0"><p className="truncate text-sm font-medium text-slate-100">{file.name}</p><p className="mt-1 text-xs text-slate-500">{formatSize(file.size)} · {onlineCopies} online {onlineCopies === 1 ? "copy" : "copies"}{local ? " · stored here" : source ? ` · on ${source.name}` : ""}</p></div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {onlineCopies < 2 && <span className="mr-1 text-[11px] text-amber-200">Single copy</span>}
                        <button onClick={() => void downloadFile(file)} disabled={busyFiles.includes(file.id)} aria-label={`Download ${file.name}`} className="rounded-lg border border-white/10 p-2.5 text-slate-300 hover:bg-white/5 disabled:opacity-40"><Download size={15} /></button>
                        <button onClick={() => removeFile(file)} aria-label={`Remove ${file.name}`} className="rounded-lg border border-red-400/20 p-2.5 text-red-200 hover:bg-red-400/10"><Trash2 size={15} /></button>
                      </div>
                    </div>;
                  })}
                </div>
              )}
            </div>

            <div className="rounded-2xl border border-white/10 bg-white/[0.025] p-5">
              <div className="flex items-center justify-between"><h2 className="flex items-center gap-2 font-semibold"><Users size={16} /> Participants</h2><span className="text-xs text-slate-500">{peers.length + 1} connected</span></div>
              <div className="mt-3 flex items-center justify-between rounded-xl bg-black/20 p-3 text-sm"><span className="flex items-center gap-2"><span className="size-2 rounded-full bg-lime-300" />{name} (you)</span><span className="text-xs text-slate-500">Online</span></div>
              {peers.map((peer) => <div key={peer.id} className="mt-2 flex items-center justify-between rounded-xl bg-black/20 p-3 text-sm"><span className="flex min-w-0 items-center gap-2 truncate"><span className="size-2 shrink-0 rounded-full bg-lime-300" />{peer.name}</span><span className="ml-2 flex shrink-0 items-center gap-2 text-xs text-slate-500"><span>{peerStatuses[peer.id] ?? "Online"}</span><span className="flex items-center gap-1"><HardDrive size={12} />{formatSize(peer.storageBytes)} free</span></span></div>)}
            </div>
            <button onClick={disconnect} className="flex items-center gap-2 text-xs text-slate-500 hover:text-white"><X size={14} /> Leave shared board</button>
          </div>
        )}

        {pendingOffer && <div className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-5">
          <div className="w-full max-w-md rounded-2xl border border-white/10 bg-slate-950 p-6 shadow-2xl">
            <h2 className="text-lg font-semibold">Store a shared copy?</h2>
            <p className="mt-2 text-sm leading-6 text-slate-400">{pendingOffer.peerName} wants to store <span className="text-white">{pendingOffer.offer.name}</span> on your device ({formatSize(pendingOffer.offer.size)}). Your browser storage quota applies.</p>
            <div className="mt-5 flex gap-3"><button onClick={() => resolveOffer(true)} className="flex-1 rounded-xl bg-lime-300 px-4 py-3 text-sm font-semibold text-slate-950"><Check className="mr-2 inline" size={15} />Accept</button><button onClick={() => resolveOffer(false)} className="flex-1 rounded-xl border border-white/10 px-4 py-3 text-sm text-slate-300">Decline</button></div>
          </div>
        </div>}

        {error && <div role="alert" className="mt-5 rounded-xl border border-red-400/20 bg-red-400/[0.06] px-4 py-3 text-sm text-red-200">{error}</div>}
        <div className="mt-8 rounded-xl border border-amber-300/15 bg-amber-300/[0.04] p-4 text-xs leading-5 text-amber-100/80">Files stay in browser-local storage and move directly between peers when a direct connection succeeds. Replication needs another participant to accept storage. If every device holding a file goes offline, it is temporarily unavailable. The board catalogue is coordinated by the signaling service; file contents are not uploaded there.</div>
      </section>
    </main>
  );
}

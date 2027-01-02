"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft, Download, File as FileIcon, FilePlus2, LoaderCircle, Trash2, Wifi, Archive, NotebookPen, Copy, Save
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
  storeReceivedBoardFile, prepareBoardFile
} from "@/lib/board-storage";
import { createZipBlob } from "@/lib/zip";
import { listReceiveCheckpoints, type IncomingFileOffer, type ReceivedFile, type ResumeOffer, type TransferProgress } from "@/lib/p2p";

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
  const pendingSourceAttemptsRef = useRef(new Map<string, { peerId: string; resolve: (error: Error) => void }>());
  const lastActivitySignalRef = useRef(0);
  const bulkReceiversRef = useRef(new Map<string, (file: File) => void>());
  const bulkRejectorsRef = useRef(new Map<string, (error: Error) => void>());
  const bulkPromisesRef = useRef(new Map<string, Promise<File>>());
  const bulkTimeoutsRef = useRef(new Map<string, number>());
  const remoteReplicaWaitersRef = useRef(new Map<string, { resolve: (ready: boolean) => void; timeout: number }>());
  const settleRemoteReplica = (fileId: string, ready: boolean) => {
    const waiter = remoteReplicaWaitersRef.current.get(fileId);
    if (!waiter) return;
    window.clearTimeout(waiter.timeout);
    remoteReplicaWaitersRef.current.delete(fileId);
    waiter.resolve(ready);
  };
  const waitForRemoteReplica = (fileId: string): Promise<boolean> => {
    const localPeer = getPersistentPeerId();
    const current = filesRef.current.find((file) => file.id === fileId);
    if (current?.replicaPeerIds.some((id) => id !== localPeer && peersRef.current.some((peer) => peer.id === id))) {
      return Promise.resolve(true);
    }
    if (peersRef.current.length === 0) return Promise.resolve(false);
    return new Promise((resolve) => {
      const timeout = window.setTimeout(() => {
        remoteReplicaWaitersRef.current.delete(fileId);
        resolve(false);
      }, 60 * 60_000);
      remoteReplicaWaitersRef.current.set(fileId, { resolve, timeout });
    });
  };
  const [peerId, setPeerId] = useState("");
  const [peers, setPeers] = useState<BoardPeer[]>([]);
  const [files, setFiles] = useState<BoardFileRecord[]>([]);
  const [status, setStatus] = useState("Not connected");
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState("");
  const [transferProgress, setTransferProgress] = useState<Array<{ peerId: string; progress: TransferProgress }>>([]);
  const [resumeOffers, setResumeOffers] = useState<Array<{ peerId: string; offer: ResumeOffer }>>([]);
  const [busyFiles, setBusyFiles] = useState<string[]>([]);
  const [downloadingAll, setDownloadingAll] = useState(false);
  const [noteText, setNoteText] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const [saveStatus, setSaveStatus] = useState("");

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
      const saved = await storeReceivedBoardFile(boardId, received, expected.sha256);
      // Repair the signaling catalogue before advertising this durable replica.
      // This is idempotent for an existing entry and recreates metadata if the
      // coordinator restarted or lost the in-memory record during the transfer.
      clientRef.current?.publishFiles([expected], false);
      clientRef.current?.advertiseReplica(fileId);
      const bulkReceiver = bulkReceiversRef.current.get(fileId);
      if (bulkReceiver) {
        bulkReceiversRef.current.delete(fileId);
        bulkRejectorsRef.current.delete(fileId);
        bulkReceiver(saved.file);
      } else {
        // Background replication and resumed transfers must not trigger a
        // browser download outside a user gesture. The file is already saved;
        // the Download button can now read this durable copy synchronously.
        setStatus(`Saved ${received.name} to this device`);
      }
    } catch (cause) {
      const failure = cause instanceof Error ? cause : new Error("Could not store the received board file.");
      if (received.boardFileId) {
        try { clientRef.current?.reportReplicaFailure(received.boardFileId); } catch { /* Signaling may already be disconnected. */ }
        bulkRejectorsRef.current.get(received.boardFileId)?.(failure);
        bulkReceiversRef.current.delete(received.boardFileId);
        bulkRejectorsRef.current.delete(received.boardFileId);
        bulkPromisesRef.current.delete(received.boardFileId);
      }
      setError(failure.message);
      throw failure;
    } finally {
      setBusyFiles((current) => current.filter((id) => id !== received.boardFileId));
    }
    void sourcePeerId;
  };

  const askToAccept = (_sourcePeerId: string, offer: IncomingFileOffer) => {
    // Resume offers refer to a previously verified local checkpoint and do not
    // carry a board file ID. Accept them automatically for this shared drop.
    if (offer.resume) return Promise.resolve(true);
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
        setNoteText(typeof event.notepad === "string" ? event.notepad : "");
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
        for (const file of filesRef.current) managerRef.current?.forgetSourceFile(file.id);
        updateFiles(() => []);
        setStatus("Drop automatically cleared after 10 minutes of inactivity.");
        break;
      }
      case "notepad-updated": {
        if (typeof event.text === "string" && typeof event.revision === "number") {
          setNoteText(event.text);
          setSaveStatus("Shared with everyone");
          window.setTimeout(() => setSaveStatus(""), 2_000);
        }
        break;
      }
      case "peer-joined": {
        const peer = event.peer as BoardPeer | undefined;
        if (peer?.id) {
          const nextPeers = peersRef.current.some((item) => item.id === peer.id)
            ? peersRef.current
            : [...peersRef.current, peer];
          peersRef.current = nextPeers;
          setPeers(nextPeers);
        }
        break;
      }
      case "peer-left":
        if (typeof event.peerId === "string") {
          const remainingPeers = peersRef.current.filter((item) => item.id !== event.peerId);
          peersRef.current = remainingPeers;
          setPeers(remainingPeers);
          managerRef.current?.closePeer(event.peerId);
          if (remainingPeers.length === 0) {
            // No remote receiver remains; let the active upload finish using
            // its sender-side durable copy instead of holding the batch lock.
            for (const fileId of remoteReplicaWaitersRef.current.keys()) {
              settleRemoteReplica(fileId, false);
            }
          }
        }
        break;
      case "replica-failed": {
        const fileId = typeof event.fileId === "string" ? event.fileId : "";
        const failedPeerId = typeof event.peerId === "string" ? event.peerId : "";
        const otherReceivers = peersRef.current.filter((peer) => peer.id !== failedPeerId);
        if (fileId && otherReceivers.length === 0) settleRemoteReplica(fileId, false);
        break;
      }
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
          // Resolve the sender's batch gate only after a remote peer has
          // advertised its verified durable replica.
          if (file.createdBy === getPersistentPeerId() &&
              file.replicaPeerIds.some((id) => id !== getPersistentPeerId() && peersRef.current.some((peer) => peer.id === id))) {
            settleRemoteReplica(file.id, true);
          } else if (file.createdBy !== getPersistentPeerId()) {
            void replicateFileIfNeeded(file);
          }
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
          managerRef.current?.forgetSourceFile(tombstone.fileId);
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
    if (!force && clientRef.current?.isConnected()) {
      setConnected(true);
      return;
    }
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
        onStatus: (sourcePeerId, value) => {
          const source = peersRef.current.find((peer) => peer.id === sourcePeerId);
          setStatus(source ? `${source.name}: ${value}` : value);
        },
        onProgress: (sourcePeerId, progress) => {
          setTransferProgress((current) => {
            if (!progress) return current.filter((item) => item.peerId !== sourcePeerId);
            if (progress.complete) {
              return current.filter((item) =>
                item.peerId !== sourcePeerId ||
                (item.progress.direction !== progress.direction &&
                 (progress.fileName === "" || item.progress.fileName !== progress.fileName))
              );
            }
            const remaining = current.filter((item) =>
              item.peerId !== sourcePeerId ||
              item.progress.direction !== progress.direction ||
              item.progress.fileName !== progress.fileName
            );
            return [...remaining, { peerId: sourcePeerId, progress }];
          });
          const now = Date.now();
          if (now - lastActivitySignalRef.current >= 30_000) {
            lastActivitySignalRef.current = now;
            try { client.activity(); } catch { /* The signaling socket may close during a transfer. */ }
          }
        },
        onResumeOffers: (sourcePeerId, offers) => {
          setResumeOffers((current) => [
            ...current.filter((item) => item.peerId !== sourcePeerId),
            ...offers.map((offer) => ({ peerId: sourcePeerId, offer }))
          ]);
          const sourcePeer = peersRef.current.find((peer) => peer.id === sourcePeerId);
          for (const offer of offers) {
            const boardFile = offer.boardFileId
              ? filesRef.current.find((file) => file.id === offer.boardFileId)
              : undefined;
            if (!boardFile || !sourcePeer) continue;
            void (async () => {
              const activeSource = managerRef.current?.getSourceFile(boardFile.id);
              const storedSource = activeSource ? null : await getStoredBoardFile(boardIdRef.current, boardFile.id);
              const sourceFile = activeSource ?? storedSource?.file;
              if (!sourceFile || !managerRef.current) throw new Error("Original source file is unavailable for resume.");
              await managerRef.current.resumeFile(sourcePeer.id, sourcePeer.name, sourceFile, offer);
              setResumeOffers((current) => current.filter((item) =>
                !(item.peerId === sourcePeerId && item.offer.transferId === offer.transferId)
              ));
            })().catch((cause) => {
              const reason = cause instanceof Error ? cause.message : `Could not resume ${offer.name}.`;
              if (boardFile) managerRef.current?.notifyFileUnavailable(sourcePeerId, boardFile.id, reason);
              setError(reason);
            });
          }
        },
        onReceived: (id, file) => handleReceived(id, file),
        onFileUnavailable: (sourcePeerId, fileId, reason) => {
          const attempt = pendingSourceAttemptsRef.current.get(fileId);
          if (attempt?.peerId === sourcePeerId) attempt.resolve(new Error(reason));
        },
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
    const verifyOnResume = async () => {
      const current = clientRef.current;
      if (!current) {
        if (!connectionPromiseRef.current) await connect().catch(() => undefined);
        return;
      }
      // A readyState=OPEN socket may still be dead on the server after Android
      // suspends Chrome. Verify with an acknowledged heartbeat before reconnecting.
      const alive = await current.verifyConnection();
      if (!alive && !connectionPromiseRef.current) await connect(true).catch(() => undefined);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        wasHidden = true;
        return;
      }
      if (document.visibilityState === "visible" && wasHidden) {
        wasHidden = false;
        void verifyOnResume();
      }
    };
    const onFocus = () => {
      if (!clientRef.current || !clientRef.current.isConnected()) void verifyOnResume();
    };
    const onOnline = () => { void verifyOnResume(); };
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


  const uploadFiles = async (selected: File[] | null) => {
    if (!selected?.length) return;
    setUploading(true);
    setError("");
    let activityTimer: number | null = null;
    let lockAcquired = false;
    const preparedFileIds: string[] = [];
    const storedFileIds = new Set<string>();
    try {
      const previousClient = clientRef.current;
      const alive = previousClient ? await previousClient.verifyConnection() : false;
      if (!alive) await connect(Boolean(previousClient));
      const boardId = boardIdRef.current;
      const client = clientRef.current;
      if (!boardId || !client?.isConnected()) {
        throw new Error("Could not reconnect to the local drop. Please try uploading again.");
      }

      setUploadProgress("Waiting for your turn in the shared upload queue…");
      await client.acquireUploadLock();
      lockAcquired = true;
      client.activity();
      activityTimer = window.setInterval(() => {
        try { client.activity(); } catch { /* The socket may close while the file is being stored. */ }
      }, 60_000);

      const batch = Array.from(selected);
      for (let index = 0; index < batch.length; index += 1) {
        const file = batch[index];
        setUploadProgress(`Preparing ${index + 1}/${batch.length}: ${file.name}`);
        const prepared = await prepareBoardFile(boardId, file);
        preparedFileIds.push(prepared.id);
        managerRef.current?.registerSourceFile(prepared.id, file);

        try {
          // Publish a hidden manifest first. With no receiver this only stores
          // locally; a peer joining during the save can still start streaming.
          client.publishFiles([prepared], true);
          setUploadProgress(`Saving ${index + 1}/${batch.length}: ${file.name}`);
          await storeBoardFile(boardId, file, prepared.id, prepared);
          storedFileIds.add(prepared.id);
          // The sender now has a verified durable copy. Publish it immediately
          // and release the shared upload queue after this batch; remote replicas
          // continue streaming in the background and advertise themselves when
          // their durable save completes. Never hold the global sender queue
          // while waiting for a receiver, as that can deadlock concurrent peers.
          client.publishFiles([prepared], false);
        } catch (cause) {
          try { client.cancelPendingUpload(prepared.id); } catch { /* The connection may already be gone. */ }
          client.withdrawReplica(prepared.id);
          throw cause;
        } finally {
          // Keep the original File handle as an in-memory source for this page
          // session. OPFS remains the durable fallback after a refresh.
        }
      }
      setUploadProgress(`Added ${storedFileIds.size} file(s) to the drop.`);
      window.setTimeout(() => setUploadProgress(""), 2_500);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not upload these files to the board.");
    } finally {
      for (const fileId of preparedFileIds) {
        if (!storedFileIds.has(fileId)) {
          managerRef.current?.forgetSourceFile(fileId);
          try { clientRef.current?.withdrawReplica(fileId); } catch { /* Best-effort cleanup after a failed upload. */ }
        }
      }
      if (lockAcquired) {
        try { clientRef.current?.releaseUploadLock(); } catch { /* Connection may have closed. */ }
      }
      if (activityTimer !== null) window.clearInterval(activityTimer);
      setUploading(false);
    }
  };
  const copyNote = async () => {
    try {
      await navigator.clipboard.writeText(noteText);
      setCopyStatus("Copied to clipboard");
    } catch {
      setError("Clipboard access was blocked by this browser. Select the text and copy it manually.");
    }
    window.setTimeout(() => setCopyStatus(""), 2_000);
  };

  const saveNote = () => {
    if (!noteText.trim()) return;
    if (new TextEncoder().encode(noteText).byteLength > 48 * 1024) {
      setError("The shared notepad is limited to 48 KB of text.");
      return;
    }
    try {
      if (!clientRef.current?.isConnected()) throw new Error("Reconnect to the local drop before saving the shared note.");
      clientRef.current.saveNotepad(noteText);
      setSaveStatus("Saving for everyone…");
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save the shared note.");
    }
  };

  const clearNote = () => {
    try {
      if (!clientRef.current?.isConnected()) throw new Error("Reconnect to the local drop before clearing the shared note.");
      clientRef.current.clearNotepad();
      setNoteText("");
      setSaveStatus("Cleared for everyone");
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not clear the shared note.");
    }
    window.setTimeout(() => setSaveStatus(""), 2_000);
  };

  const downloadFile = async (file: BoardFileRecord) => {
    setError("");
    clientRef.current?.activity();
    setBusyFiles((current) => current.includes(file.id) ? current : [...current, file.id]);
    try {
      const completed = await ensureLocalFile(file);
      const url = URL.createObjectURL(completed);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = file.name;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setStatus(`Downloaded ${file.name}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not download this file.");
    } finally {
      setBusyFiles((current) => current.filter((id) => id !== file.id));
    }
  };

  const waitForBulkFile = (file: BoardFileRecord): Promise<File> => {
    const existing = bulkPromisesRef.current.get(file.id);
    if (existing) return existing;
    const promise = new Promise<File>((resolve, reject) => {
      bulkRejectorsRef.current.set(file.id, (error) => {
        const timeout = bulkTimeoutsRef.current.get(file.id);
        if (timeout !== undefined) window.clearTimeout(timeout);
        bulkTimeoutsRef.current.delete(file.id);
        bulkReceiversRef.current.delete(file.id);
        bulkRejectorsRef.current.delete(file.id);
        bulkPromisesRef.current.delete(file.id);
        reject(error);
      });
      bulkReceiversRef.current.set(file.id, (received) => {
        const timeout = bulkTimeoutsRef.current.get(file.id);
        if (timeout !== undefined) window.clearTimeout(timeout);
        bulkTimeoutsRef.current.delete(file.id);
        bulkReceiversRef.current.delete(file.id);
        bulkRejectorsRef.current.delete(file.id);
        bulkPromisesRef.current.delete(file.id);
        resolve(received);
      });
    });
    bulkPromisesRef.current.set(file.id, promise);
    return promise;
  };

  // Only one incoming transfer may write to a P2PSession at a time. Queue
  // every file request until its verified receive and durable board save finish.
  const receiveQueueRef = useRef<Promise<void>>(Promise.resolve());

  const ensureLocalFile = (file: BoardFileRecord): Promise<File> => {
    const existing = bulkPromisesRef.current.get(file.id);
    if (existing) return existing;
    const received = waitForBulkFile(file);
    const previous = receiveQueueRef.current;
    const task = previous.catch(() => undefined).then(async () => {
      try {
        const boardId = boardIdRef.current;
        if (!boardId || !managerRef.current) throw new Error("The local drop is not connected.");
        const local = await getStoredBoardFile(boardId, file.id).catch(() => null);
        if (local) {
          const waiting = bulkReceiversRef.current.get(file.id);
          if (waiting) {
            bulkReceiversRef.current.delete(file.id);
            bulkRejectorsRef.current.delete(file.id);
            waiting(local.file);
          }
          return;
        }
        const localPeerId = getPersistentPeerId();
        const onlinePeers = peersRef.current.filter((peer) => peer.id !== localPeerId);
        // Replica metadata can lag behind peer reconnects or a catalogue repair.
        // Probe every online peer, preferring peers currently advertised as replicas.
        const advertised = onlinePeers.filter((peer) => file.replicaPeerIds.includes(peer.id));
        const unadvertised = onlinePeers.filter((peer) => !file.replicaPeerIds.includes(peer.id));
        const sources = [...advertised, ...unadvertised];
        if (!sources.length) throw new Error("No other device is currently online to provide this file.");
        // Arm the overall timeout only when this file reaches the head of the receive
        // queue, not while it is waiting behind other large transfers.
        const timeout = window.setTimeout(() => {
          bulkTimeoutsRef.current.delete(file.id);
          bulkRejectorsRef.current.get(file.id)?.(new Error(`Timed out while downloading ${file.name}.`));
          expectedRequestsRef.current.delete(file.id);
        }, 60 * 60_000);
        bulkTimeoutsRef.current.set(file.id, timeout);
        const checkpoints = await listReceiveCheckpoints().catch(() => []);
        // A checkpoint is resumable only when it belongs to this exact board file.
        // Filename/size/MIME matching can silently attach a different file with the same name.
        const checkpointExists = checkpoints.some((item) => item.boardFileId === file.id);
        const completion = received.then(
          (saved) => ({ kind: "received" as const, saved }),
          (error) => ({ kind: "failed" as const, error })
        );
        let lastSourceError: Error | null = null;
        for (const source of sources) {
          const unavailable = new Promise<{ kind: "unavailable"; error: Error }>((resolve) => {
            pendingSourceAttemptsRef.current.set(file.id, {
              peerId: source.id,
              resolve: (error) => resolve({ kind: "unavailable", error })
            });
          });
          try {
            if (checkpointExists) {
              await managerRef.current.connectToPeer(source.id, source.name);
            } else {
              expectedRequestsRef.current.add(file.id);
              await managerRef.current.requestFile(source.id, source.name, file.id);
            }
            const result = await Promise.race([completion, unavailable]);
            if (result.kind === "received") return;
            if (result.kind === "failed") throw result.error;
            lastSourceError = result.error;
          } catch (cause) {
            lastSourceError = cause instanceof Error ? cause : new Error(`Could not download from ${source.name}.`);
          } finally {
            expectedRequestsRef.current.delete(file.id);
            if (pendingSourceAttemptsRef.current.get(file.id)?.peerId === source.id) {
              pendingSourceAttemptsRef.current.delete(file.id);
            }
          }
        }
        throw lastSourceError ?? new Error(`No available device could provide ${file.name}.`);
      } catch (cause) {
        const failure = cause instanceof Error ? cause : new Error(`Could not receive ${file.name}.`);
        bulkRejectorsRef.current.get(file.id)?.(failure);
        bulkReceiversRef.current.delete(file.id);
        bulkRejectorsRef.current.delete(file.id);
        bulkPromisesRef.current.delete(file.id);
        expectedRequestsRef.current.delete(file.id);
        throw failure;
      }
    });
    receiveQueueRef.current = task.then(() => undefined, () => undefined);
    void task.catch(() => undefined);
    return received;
  };
  const replicateFileIfNeeded = async (file: BoardFileRecord) => {
    try {
      await ensureLocalFile(file);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : `Could not replicate ${file.name} to this device.`);
    }
  };

  const downloadAll = async () => {
    if (!completedFiles.length || downloadingAll) return;
    setDownloadingAll(true);
    setError("");
    clientRef.current?.activity();
    const entries: Array<{ name: string; file: File }> = [];
    try {
      for (let index = 0; index < completedFiles.length; index += 1) {
        const item = completedFiles[index];
        let local = await getStoredBoardFile(boardIdRef.current, item.id).catch(() => null);
        if (!local) {
          await ensureLocalFile(item);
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
      for (const item of completedFiles) {
        bulkReceiversRef.current.delete(item.id);
        bulkRejectorsRef.current.get(item.id)?.(new Error("Bulk download was cancelled."));
        bulkRejectorsRef.current.delete(item.id);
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
  const completedFiles = files.filter((file) => file.uploading !== true);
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

        {!isConnected && (
          <div className="mt-5 rounded-xl border border-amber-300/20 bg-amber-300/[0.05] px-4 py-3 text-sm text-amber-100/90">
            Reconnecting to the local drop… Your selected file will be kept and uploaded when the connection returns.
          </div>
        )}
        <div className="mt-8 space-y-5">
            <section className="rounded-2xl border border-white/10 bg-white/[0.025] p-5">
              <div className="mb-4 flex items-center gap-3">
                <span className="grid size-10 place-items-center rounded-xl bg-lime-300/10 text-lime-200"><NotebookPen size={19} /></span>
                <div>
                  <h2 className="font-semibold">Shared notepad</h2>
                  <p className="mt-1 text-xs text-slate-500">Write or paste text, then save it for everyone on this network.</p>
                </div>
              </div>
              <label htmlFor="shared-note-text" className="mb-1.5 block text-xs font-medium text-slate-400">Text</label>
              <textarea id="shared-note-text" value={noteText} onChange={(event) => setNoteText(event.target.value)} placeholder="Type or paste anything here…" rows={8} className="w-full resize-y rounded-xl border border-white/10 bg-black/20 px-3 py-3 font-mono text-sm leading-6 text-slate-100 outline-none placeholder:text-slate-600 focus:border-lime-300/40" />
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                <span className="text-xs text-slate-500">{noteText.length.toLocaleString()} characters{copyStatus ? ` · ${copyStatus}` : saveStatus ? ` · ${saveStatus}` : ""}</span>
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => void copyNote()} disabled={!noteText} className="inline-flex items-center gap-2 rounded-xl border border-white/10 px-3.5 py-2.5 text-xs font-semibold text-slate-200 hover:bg-white/5 disabled:opacity-40"><Copy size={14} /> Copy</button>
                  <button type="button" onClick={saveNote} disabled={!noteText.trim()} className="inline-flex items-center gap-2 rounded-xl bg-lime-300 px-3.5 py-2.5 text-xs font-semibold text-slate-950 hover:bg-lime-200 disabled:opacity-40"><Save size={14} /> Save</button>
                  <button type="button" onClick={clearNote} disabled={!noteText} className="inline-flex items-center gap-2 rounded-xl border border-red-400/20 px-3.5 py-2.5 text-xs font-semibold text-red-200 hover:bg-red-400/10 disabled:opacity-40"><Trash2 size={14} /> Clear</button>
                </div>
              </div>
            </section>
            <div className="rounded-2xl border border-dashed border-white/15 bg-white/[0.025] p-5" onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); void uploadFiles(Array.from(event.dataTransfer.files)); }}>
              <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-semibold">Shared drop</h2><p className="mt-1 text-xs text-slate-500">Anyone on this network can add, download, or remove files.</p></div>
                <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => void downloadAll()} disabled={!completedFiles.length || downloadingAll} className="inline-flex items-center gap-2 rounded-xl border border-white/10 px-4 py-2.5 text-xs font-semibold text-slate-200 hover:bg-white/5 disabled:opacity-40">
                  <Archive size={15} /> Download all
                </button>
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-lime-300 px-4 py-2.5 text-xs font-semibold text-slate-950">
                  <FilePlus2 size={15} /> Upload files
                  <input type="file" multiple className="sr-only" disabled={uploading} onChange={(event) => { const list = event.currentTarget.files ? Array.from(event.currentTarget.files) : []; event.currentTarget.value = ""; void uploadFiles(list); }} />
                </label>
                </div>
              </div>
              {uploadProgress && <p className="mt-3 flex items-center gap-2 text-xs text-lime-200"><LoaderCircle size={14} className="animate-spin" />{uploadProgress}</p>}
              {completedFiles.length === 0 ? <div className="mt-5 rounded-xl border border-dashed border-white/10 p-8 text-center text-sm text-slate-500">{files.some((file) => file.uploading) ? "A transfer is in progress. Completed files will appear here." : "Nothing here yet. Drop a file to share it with this network."}</div> : (
                <div className="mt-4 divide-y divide-white/10">
                  {completedFiles.map((file) => {
                    // An online peer may have a valid copy even if its replica
                    // advertisement is stale; let the downloader probe online peers.
                    const canDownload = file.replicaPeerIds.includes(peerId) || peers.some((peer) => peer.id !== peerId);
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

        {transferProgress.length > 0 && (
          <div className="mt-5 space-y-3">
            {transferProgress.map(({ peerId: sourcePeerId, progress }) => {
              const percent = progress.total > 0 ? Math.min(100, Math.round(progress.sent / progress.total * 100)) : 100;
              const peerName = peersRef.current.find((peer) => peer.id === sourcePeerId)?.name ?? "Another device";
              return (
                <div key={sourcePeerId} className="rounded-xl border border-white/10 bg-white/[0.035] p-4">
                  <div className="flex items-center justify-between gap-3 text-sm">
                    <span className="min-w-0 truncate font-medium">{progress.fileName} · {peerName}</span>
                    <span className="shrink-0 text-xs text-slate-400">{percent}%</span>
                  </div>
                  <div className="mt-3 h-2 overflow-hidden rounded-full bg-white/10">
                    <div className="h-full rounded-full bg-lime-300 transition-all" style={{ width: `${percent}%` }} />
                  </div>
                  <p className="mt-2 text-xs text-slate-500">
                    {progress.direction === "sending" ? "Sending" : "Receiving"} · {formatSize(progress.sent)} of {formatSize(progress.total)}
                  </p>
                </div>
              );
            })}
          </div>
        )}

        {resumeOffers.length > 0 && (
          <div className="mt-5 rounded-xl border border-amber-300/20 bg-amber-300/[0.04] p-4">
            <p className="text-sm font-semibold text-amber-100">Resuming interrupted transfers</p>
            <p className="mt-1 text-xs text-slate-400">A verified checkpoint was found. The transfer will continue from the saved position automatically.</p>
            {resumeOffers.map(({ peerId: sourcePeerId, offer }) => (
              <div key={`${sourcePeerId}:${offer.transferId}`} className="mt-3 rounded-lg border border-white/10 px-3 py-3">
                <p className="truncate text-sm font-medium">{offer.name}</p>
                <p className="mt-1 text-xs text-slate-500">{formatSize(offer.committedOffset)} of {formatSize(offer.size)} already received</p>
              </div>
            ))}
          </div>
        )}

        {error && <div role="alert" className="mt-5 rounded-xl border border-red-400/20 bg-red-400/[0.06] px-4 py-3 text-sm text-red-200">{error}</div>}
        <div className="mt-8 rounded-xl border border-amber-300/15 bg-amber-300/[0.04] p-4 text-xs leading-5 text-amber-100/80">File contents stay in browser-local storage and transfer directly between devices. Files remain while at least one device is connected. After the last device leaves, the drop clears in 10 minutes.</div>
      </section>
    </main>
  );
}

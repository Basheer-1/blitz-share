"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Check, Copy, Wifi, X } from "lucide-react";
import { discoverLocalHost, isValidLocalHostAddress, LocalLobbyClient, type LocalPeer, type LocalPending, type LocalMessage, type LocalHostInfo } from "@/lib/local-lobby";
import { LocalTransferManager, type LocalTransferSessionView } from "@/lib/local-transfer";
import { saveReceivedFile, type ReceivedFile, type IncomingFileOffer } from "@/lib/p2p";

type PendingFileConsent = { id: string; peerId: string; peerName: string; offer: IncomingFileOffer; resolve: (accepted: boolean) => void };

export default function LocalWifiPage() {
  const clientRef = useRef<LocalLobbyClient | null>(null);
  const transferManagerRef = useRef<LocalTransferManager | null>(null);
  const pendingOffersRef = useRef<PendingFileConsent[]>([]);
  const hostAddressRef = useRef("");
  const hostPortRef = useRef(4443);
  const [name, setName] = useState("");
  const [joinToken, setJoinToken] = useState("");
  const [hostAddress, setHostAddress] = useState("");
  const [hostAddresses, setHostAddresses] = useState<LocalHostInfo["addresses"]>([]);
  const [hostPort, setHostPort] = useState(4443);
  const [role, setRole] = useState<"idle" | "host" | "participant">("idle");
  const [status, setStatus] = useState("Not connected");
  const [error, setError] = useState("");
  const [peers, setPeers] = useState<LocalPeer[]>([]);
  const [pending, setPending] = useState<LocalPending[]>([]);
  const [inviteUrl, setInviteUrl] = useState("");
  const [copied, setCopied] = useState(false);
  const [localHostReady, setLocalHostReady] = useState(false);
  const [checkingHost, setCheckingHost] = useState(false);
  const [transferSessions, setTransferSessions] = useState<LocalTransferSessionView[]>([]);
  const [receivedFiles, setReceivedFiles] = useState<Array<{ id: string; file: ReceivedFile; peerName: string }>>([]);
  const [pendingOffers, setPendingOffers] = useState<PendingFileConsent[]>([]);
  const [savingFileId, setSavingFileId] = useState("");

  useEffect(() => {
    const params = new URLSearchParams(window.location.hash.slice(1));
    const token = params.get("join");
    const query = new URLSearchParams(window.location.search);
    const inviteHost = query.get("host") ?? "";
    const invitePort = Number(query.get("port") ?? 4443);
    if (token) setJoinToken(token);
    if (isValidLocalHostAddress(inviteHost) && inviteHost !== "127.0.0.1") {
      setHostAddress(inviteHost);
      hostAddressRef.current = inviteHost;
      const validPort = Number.isInteger(invitePort) && invitePort > 0 && invitePort <= 65535 ? invitePort : 4443;
      setHostPort(validPort);
      hostPortRef.current = validPort;
      setLocalHostReady(true);
    }
    return () => {
      pendingOffersRef.current.forEach((item) => item.resolve(false));
      transferManagerRef.current?.close();
      clientRef.current?.close();
    };
  }, []);

  const handleMessage = (message: LocalMessage) => {
    switch (message.type) {
      case "signal": {
        const fromId = String(message.fromId ?? "");
        const fromName = String(message.fromName ?? peers.find((peer) => peer.id === fromId)?.name ?? "Local device");
        transferManagerRef.current?.handleSignal(fromId, fromName, message.payload);
        break;
      }
      case "host-ready": {
        const token = String(message.joinToken ?? "");
        const url = new URL(window.location.href);
        url.searchParams.set("host", hostAddressRef.current);
        url.searchParams.set("port", String(hostPortRef.current));
        url.hash = new URLSearchParams({ join: token }).toString();
        setInviteUrl(url.toString());
        setRole("host");
        setStatus("Local host is ready. Share the local link with people on this Wi-Fi.");
        break;
      }
      case "join-pending":
        setStatus("Join request sent. Waiting for host approval…");
        break;
      case "joined":
        setRole("participant");
        setPeers(Array.isArray(message.peers) ? message.peers as LocalPeer[] : []);
        setStatus("Joined the local lobby.");
        break;
      case "roster":
        setPeers(Array.isArray(message.peers) ? message.peers as LocalPeer[] : []);
        setPending(Array.isArray(message.pending) ? message.pending as LocalPending[] : []);
        break;
      case "peer-joined": {
        const peer = message.peer as LocalPeer | undefined;
        if (peer?.id) setPeers((current) => current.some((item) => item.id === peer.id) ? current : [...current, peer]);
        break;
      }
      case "peer-left":
        declinePeerOffers(String(message.peerId ?? ""));
        transferManagerRef.current?.closePeer(String(message.peerId ?? ""));
        setPeers((current) => current.filter((peer) => peer.id !== message.peerId));
        break;
      case "join-rejected":
        setStatus("The host declined the join request.");
        break;
      case "join-error":
        setError(String(message.message ?? "Could not join this local session."));
        break;
      case "host-stopped":
        declinePeerOffers();
        transferManagerRef.current?.close();
        transferManagerRef.current = null;
        setTransferSessions([]);
        setStatus("The local host stopped sharing.");
        setRole("idle");
        setPeers([]);
        setPending([]);
        break;
      default:
        break;
    }
  };

  const queueFileOffer = (offer: IncomingFileOffer, session: LocalTransferSessionView) => new Promise<boolean>((resolve) => {
    const pending: PendingFileConsent = { id: crypto.randomUUID(), peerId: session.peerId, peerName: session.peerName, offer, resolve };
    pendingOffersRef.current = [...pendingOffersRef.current, pending];
    setPendingOffers(pendingOffersRef.current);
  });

  const answerFileOffer = (id: string, accepted: boolean) => {
    const pending = pendingOffersRef.current.find((item) => item.id === id);
    if (pending) pending.resolve(accepted);
    pendingOffersRef.current = pendingOffersRef.current.filter((item) => item.id !== id);
    setPendingOffers(pendingOffersRef.current);
  };

  const declinePeerOffers = (peerId?: string) => {
    const matching = pendingOffersRef.current.filter((item) => !peerId || item.peerId === peerId);
    matching.forEach((item) => item.resolve(false));
    pendingOffersRef.current = pendingOffersRef.current.filter((item) => peerId && item.peerId !== peerId);
    setPendingOffers(pendingOffersRef.current);
  };

  const setupTransferManager = (client: LocalLobbyClient) => {
    transferManagerRef.current?.close();
    transferManagerRef.current = new LocalTransferManager(
      client,
      setTransferSessions,
      (file, session) => setReceivedFiles((current) => [...current, {
        id: crypto.randomUUID(), file, peerName: session.peerName
      }]),
      setError,
      queueFileOffer
    );
  };

  const startHost = async () => {
    setError("");
    try {
      let selectedAddress = hostAddressRef.current || hostAddress;
      let selectedPort = hostPortRef.current;
      if (hostAddresses.length === 0) {
        setCheckingHost(true);
        const info = await discoverLocalHost();
        setHostAddresses(info.addresses);
        setHostPort(info.port);
        selectedPort = info.port;
        hostPortRef.current = info.port;
        selectedAddress = info.addresses[0].address;
        setHostAddress(selectedAddress);
        hostAddressRef.current = selectedAddress;
        setLocalHostReady(true);
        setCheckingHost(false);
        if (info.addresses.length > 1) {
          setStatus("Local helper found. Choose the Wi-Fi/LAN interface, then start the host.");
          return;
        }
      }
      if (!isValidLocalHostAddress(selectedAddress) || selectedAddress === "127.0.0.1") throw new Error("Choose the computer private Wi-Fi/LAN address.");
      const client = new LocalLobbyClient(handleMessage, setStatus);
      clientRef.current = client;
      setupTransferManager(client);
      await client.startHost(name.trim(), selectedPort);
    } catch (cause) {
      setCheckingHost(false);
      setError(cause instanceof Error ? cause.message : "Could not start the local host.");
      clientRef.current?.close();
      clientRef.current = null;
    }
  };

  const join = async () => {
    setError("");
    try {
      const client = new LocalLobbyClient(handleMessage, setStatus);
      clientRef.current = client;
      setupTransferManager(client);
      await client.join(name.trim(), joinToken.trim(), hostAddress, hostPort);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not join the local host.");
      clientRef.current?.close();
      clientRef.current = null;
    }
  };

  const disconnect = () => {
    declinePeerOffers();
    transferManagerRef.current?.close();
    transferManagerRef.current = null;
    clientRef.current?.close();
    clientRef.current = null;
    setTransferSessions([]);
    setReceivedFiles([]);
    setRole("idle");
    setPeers([]);
    setPending([]);
    setInviteUrl("");
    setStatus("Disconnected");
  };

  const copyInvite = async () => {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError("Clipboard access was blocked. Copy the invitation link manually.");
    }
  };

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-4xl flex-col px-5 py-7 sm:px-8">
      <header className="flex items-center justify-between border-b border-white/10 pb-6">
        <Link href="/" className="flex items-center gap-2 text-sm text-slate-400 hover:text-white"><ArrowLeft size={16} /> Internet Sharing</Link>
        <span className="flex items-center gap-2 text-xs text-slate-400"><span className={`size-2 rounded-full ${role !== "idle" ? "bg-lime-300" : "bg-slate-500"}`} />{status}</span>
      </header>

      <section className="mx-auto w-full max-w-2xl flex-1 py-12">
        <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-lime-300/20 bg-lime-300/[0.07] px-4 py-2 text-xs font-medium text-lime-200"><Wifi size={14} /> Local network only</div>
        <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">Local Wi-Fi <span className="text-lime-300">sharing.</span></h1>
        <p className="mt-4 max-w-xl text-sm leading-6 text-slate-400">One device starts a temporary host. Other devices open its local link and request access. No room codes, public signaling service, or cloud file storage.</p>
        {joinToken && !localHostReady && <div className="mt-6 rounded-xl border border-amber-300/20 bg-amber-300/[0.05] p-4 text-left text-xs leading-5 text-amber-100/80">This invitation is missing a valid local host address. Ask the host to create a fresh invitation link.</div>}
        {!joinToken && <div className="mt-6 rounded-xl border border-white/10 bg-white/[0.025] p-4 text-left text-xs leading-5 text-slate-400">Open this page from the Blitz Share HTTPS website. The host computer runs the small local helper; participants connect to its private Wi-Fi address after granting browser Local Network permission.</div>}

        {role === "idle" ? (
          <div className="mt-8 rounded-3xl border border-white/10 bg-white/[0.025] p-6 sm:p-8">
            <label className="text-sm font-medium text-slate-300" htmlFor="local-name">Your display name</label>
            <input id="local-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={48} placeholder="e.g. Basheer's laptop" className="mt-2 w-full rounded-xl border border-white/10 bg-black/30 px-4 py-3 text-sm outline-none focus:border-lime-300/50" />
            {joinToken ? (
              <>
                <p className="mt-6 text-sm font-semibold">Join this local host</p>
                <p className="mt-1 text-xs text-slate-500">You opened a local invitation. Enter your name and request access.</p>
                <button onClick={() => void join()} disabled={!name.trim() || !localHostReady || !hostAddress} className="mt-4 w-full rounded-xl bg-lime-300 px-5 py-3 text-sm font-semibold text-slate-950 disabled:opacity-40">Request to join</button>
              </>
            ) : (
              <>
                <p className="mt-6 text-xs leading-5 text-slate-500">Run the Local Host helper on this computer. The first click detects its private network addresses; if more than one is found, choose the Wi-Fi interface before starting.</p>
                {hostAddresses.length > 1 && <label className="mt-4 block text-xs text-slate-400">Host Wi-Fi/LAN address
                  <select value={hostAddress} onChange={(event) => { setHostAddress(event.target.value); hostAddressRef.current = event.target.value; }} className="mt-2 w-full rounded-xl border border-white/10 bg-slate-950 px-4 py-3 text-sm text-white">
                    {hostAddresses.map((item) => <option key={item.address} value={item.address}>{item.address} · {item.interface}</option>)}
                  </select>
                </label>}
                <button onClick={() => void startHost()} disabled={!name.trim() || checkingHost} className="mt-4 w-full rounded-xl bg-lime-300 px-5 py-3 text-sm font-semibold text-slate-950 disabled:opacity-40">{checkingHost ? "Finding local host…" : hostAddresses.length === 0 ? "Find local host" : "Start local host"}</button>
              </>
            )}
          </div>
        ) : (
          <div className="mt-8 space-y-5">
            {role === "host" && (
              <div className="rounded-2xl border border-lime-300/20 bg-lime-300/[0.05] p-5">
                <p className="text-sm font-semibold text-lime-100">Local invitation link</p>
                <p className="mt-2 break-all rounded-xl border border-white/10 bg-black/20 p-3 text-xs text-slate-300">{inviteUrl}</p>
                <button onClick={() => void copyInvite()} className="mt-3 flex items-center gap-2 rounded-lg border border-lime-300/20 px-3 py-2 text-xs font-medium text-lime-200"><Copy size={14} />{copied ? "Copied" : "Copy local link"}</button>
                <p className="mt-3 text-xs leading-5 text-slate-500">Share this link only with devices on the same Wi-Fi. The host must remain running.</p>
              </div>
            )}
            {role === "participant" && <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 text-sm text-slate-300">You are connected to the local lobby. Select an approved device below to open a direct encrypted file-transfer connection.</div>}
            {role === "host" && (
              <div className="rounded-2xl border border-white/10 bg-white/[0.025] p-5">
                <div className="flex items-center justify-between"><h2 className="font-semibold">Join requests</h2><span className="text-xs text-slate-500">{pending.length} pending</span></div>
                {pending.length === 0 ? <p className="mt-3 text-sm text-slate-500">No pending requests.</p> : pending.map((item) => (
                  <div key={item.id} className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/20 p-3">
                    <span className="min-w-0 truncate text-sm">{item.name}</span>
                    <span className="flex shrink-0 gap-2">
                      <button onClick={() => clientRef.current?.approve(item.id)} aria-label={`Approve ${item.name}`} className="rounded-lg bg-lime-300 px-3 py-2 text-xs font-semibold text-slate-950"><Check size={14} /></button>
                      <button onClick={() => clientRef.current?.reject(item.id)} aria-label={`Reject ${item.name}`} className="rounded-lg border border-red-400/30 px-3 py-2 text-xs text-red-200"><X size={14} /></button>
                    </span>
                  </div>
                ))}
              </div>
            )}
            <div className="rounded-2xl border border-white/10 bg-white/[0.025] p-5">
              <div className="flex items-center justify-between"><h2 className="font-semibold">Participants</h2><span className="text-xs text-slate-500">{peers.length + (role === "host" ? 1 : 0)} connected</span></div>
              {role === "host" && <p className="mt-2 text-xs text-slate-500">{name} (host)</p>}
              {peers.map((peer) => {
                const outgoing = transferSessions.find((session) => session.peerId === peer.id && session.role === "sender");
                return <div key={peer.id} className="mt-3 rounded-xl border border-white/10 bg-black/20 p-3">
                  <div className="flex items-center justify-between gap-3 text-sm"><span className="flex min-w-0 items-center gap-2 truncate"><span className="size-2 shrink-0 rounded-full bg-lime-300" />{peer.name}{peer.kind === "host" ? " · host" : ""}</span>
                    {!outgoing && <button onClick={() => void transferManagerRef.current?.startSend(peer.id, peer.name).catch((cause) => setError(cause instanceof Error ? cause.message : "Could not connect to this device."))} className="shrink-0 rounded-lg bg-lime-300 px-3 py-2 text-xs font-semibold text-slate-950">Connect to send</button>}
                  </div>
                  {outgoing && <div className="mt-3 border-t border-white/10 pt-3">
                    <p className="text-xs text-slate-400">{outgoing.status}</p>
                    <label className="mt-3 inline-flex cursor-pointer items-center rounded-lg border border-lime-300/25 px-3 py-2 text-xs font-medium text-lime-200">
                      Choose files
                      <input type="file" multiple className="sr-only" disabled={Boolean(outgoing.progress)} onChange={(event) => {
                        const files = Array.from(event.currentTarget.files ?? []);
                        event.currentTarget.value = "";
                        if (files.length) void transferManagerRef.current?.sendFiles(outgoing.id, files).catch((cause) => setError(cause instanceof Error ? cause.message : "File transfer failed."));
                      }} />
                    </label>
                    {outgoing.progress && <div className="mt-3">
                      <div className="flex justify-between text-xs text-slate-500"><span>{outgoing.progress.fileName}</span><span>{outgoing.progress.total ? Math.round(outgoing.progress.sent / outgoing.progress.total * 100) : 100}%</span></div>
                      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full bg-lime-300" style={{ width: `${outgoing.progress.total ? outgoing.progress.sent / outgoing.progress.total * 100 : 100}%` }} /></div>
                    </div>}
                    {outgoing.resumeOffers.length > 0 && <div className="mt-3 border-t border-white/10 pt-3">
                      <p className="text-xs font-medium text-slate-300">Interrupted transfers available to resume</p>
                      {outgoing.resumeOffers.map((offer) => <div key={offer.transferId} className="mt-2 flex items-center justify-between gap-3 rounded-lg bg-black/20 p-2">
                        <div className="min-w-0"><p className="truncate text-xs">{offer.name}</p><p className="mt-1 text-[11px] text-slate-500">{Math.round(offer.committedOffset / (1024 * 1024))} MB of {(offer.size / (1024 * 1024)).toFixed(2)} MB saved</p></div>
                        <label className="shrink-0 cursor-pointer rounded-lg border border-lime-300/25 px-3 py-2 text-[11px] text-lime-200">
                          Resume
                          <input type="file" className="sr-only" disabled={outgoing.status !== "Connected — ready to transfer"} onChange={(event) => {
                            const file = event.currentTarget.files?.[0];
                            event.currentTarget.value = "";
                            if (file) void transferManagerRef.current?.resumeFile(outgoing.id, file, offer).catch((cause) => setError(cause instanceof Error ? cause.message : "Could not resume this file."));
                          }} />
                        </label>
                      </div>)}
                    </div>}
                  </div>}
                </div>;
              })}
              {peers.length === 0 && <p className="mt-3 text-sm text-slate-500">No other devices have joined yet.</p>}
            </div>
            {pendingOffers.length > 0 && <div className="rounded-2xl border border-amber-300/25 bg-amber-300/[0.05] p-5">
              <h2 className="font-semibold text-amber-100">Incoming file requests</h2>
              {pendingOffers.map((item) => <div key={item.id} className="mt-3 rounded-xl border border-white/10 bg-black/20 p-3">
                <p className="text-sm font-medium">{item.offer.resume ? "Resume request: " : ""}{item.offer.name}</p>
                <p className="mt-1 text-xs text-slate-400">From {item.peerName} · {(item.offer.size / (1024 * 1024)).toFixed(2)} MB</p>
                <div className="mt-3 flex gap-2">
                  <button onClick={() => answerFileOffer(item.id, true)} className="rounded-lg bg-lime-300 px-3 py-2 text-xs font-semibold text-slate-950">Accept</button>
                  <button onClick={() => answerFileOffer(item.id, false)} className="rounded-lg border border-red-400/30 px-3 py-2 text-xs text-red-200">Decline</button>
                </div>
              </div>)}
            </div>}
            {receivedFiles.length > 0 && <div className="rounded-2xl border border-lime-300/20 bg-lime-300/[0.04] p-5">
              <h2 className="font-semibold">Received files</h2>
              {receivedFiles.map((item) => <div key={item.id} className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/20 p-3">
                <div className="min-w-0"><p className="truncate text-sm">{item.file.name}</p><p className="mt-1 text-xs text-slate-500">From {item.peerName} · {(item.file.size / (1024 * 1024)).toFixed(2)} MB</p></div>
                <button disabled={savingFileId === item.id} onClick={() => {
                  setSavingFileId(item.id);
                  void saveReceivedFile(item.file).then(() => setReceivedFiles((current) => current.filter((entry) => entry.id !== item.id)))
                    .catch((cause) => setError(cause instanceof Error ? cause.message : "Could not save the received file."))
                    .finally(() => setSavingFileId(""));
                }} className="shrink-0 rounded-lg bg-lime-300 px-3 py-2 text-xs font-semibold text-slate-950 disabled:opacity-50">{savingFileId === item.id ? "Saving…" : "Save file"}</button>
              </div>)}
            </div>}
            {transferSessions.filter((session) => session.role === "receiver").map((session) => <div key={session.id} className="rounded-xl border border-white/10 bg-white/[0.025] p-3 text-xs text-slate-400">
              Incoming direct connection from {session.peerName}: {session.status}
              {session.progress && <div className="mt-2"><div className="flex justify-between"><span>{session.progress.fileName}</span><span>{session.progress.total ? Math.round(session.progress.sent / session.progress.total * 100) : 100}%</span></div><div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full bg-lime-300" style={{ width: `${session.progress.total ? session.progress.sent / session.progress.total * 100 : 100}%` }} /></div></div>}
            </div>)}
            <button onClick={disconnect} className="flex items-center gap-2 text-xs text-slate-500 hover:text-white"><X size={14} /> Disconnect local lobby</button>
          </div>
        )}

        {error && <div role="alert" className="mt-5 rounded-xl border border-red-400/20 bg-red-400/[0.06] px-4 py-3 text-sm text-red-200">{error}</div>}
        <div className="mt-8 rounded-xl border border-amber-300/15 bg-amber-300/[0.04] p-4 text-xs leading-5 text-amber-100/80">Local signaling uses the browser Local Network permission to reach the host over the same Wi-Fi. File bytes remain direct between browsers; real-device interoperability and router-scale testing are still required.</div>
      </section>
    </main>
  );
}

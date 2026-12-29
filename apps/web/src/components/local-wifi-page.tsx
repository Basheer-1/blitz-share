"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Check, Copy, Wifi, X } from "lucide-react";
import { LocalLobbyClient, type LocalPeer, type LocalPending, type LocalMessage } from "@/lib/local-lobby";

export default function LocalWifiPage() {
  const clientRef = useRef<LocalLobbyClient | null>(null);
  const [name, setName] = useState("");
  const [joinToken, setJoinToken] = useState("");
  const [role, setRole] = useState<"idle" | "host" | "participant">("idle");
  const [status, setStatus] = useState("Not connected");
  const [error, setError] = useState("");
  const [peers, setPeers] = useState<LocalPeer[]>([]);
  const [pending, setPending] = useState<LocalPending[]>([]);
  const [inviteUrl, setInviteUrl] = useState("");
  const [copied, setCopied] = useState(false);
  const [localHostReady, setLocalHostReady] = useState(false);
  const [checkingHost, setCheckingHost] = useState(true);

  useEffect(() => {
    const params = new URLSearchParams(window.location.hash.slice(1));
    const token = params.get("join");
    if (token) setJoinToken(token);
    void fetch("/health", { cache: "no-store" })
      .then(async (response) => response.ok ? await response.json() as { service?: string } : null)
      .then((data) => setLocalHostReady(data?.service === "blitz-share-local-host"))
      .catch(() => setLocalHostReady(false))
      .finally(() => setCheckingHost(false));
    return () => clientRef.current?.close();
  }, []);

  const handleMessage = (message: LocalMessage) => {
    switch (message.type) {
      case "host-ready": {
        const token = String(message.joinToken ?? "");
        const url = new URL(window.location.href);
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
        setPeers((current) => current.filter((peer) => peer.id !== message.peerId));
        break;
      case "join-rejected":
        setStatus("The host declined the join request.");
        break;
      case "join-error":
        setError(String(message.message ?? "Could not join this local session."));
        break;
      case "host-stopped":
        setStatus("The local host stopped sharing.");
        setRole("idle");
        setPeers([]);
        setPending([]);
        break;
      default:
        break;
    }
  };

  const startHost = async () => {
    setError("");
    try {
      const client = new LocalLobbyClient(handleMessage, setStatus);
      clientRef.current = client;
      await client.startHost(name.trim());
    } catch (cause) {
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
      await client.join(name.trim(), joinToken.trim());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not join the local host.");
      clientRef.current?.close();
      clientRef.current = null;
    }
  };

  const disconnect = () => {
    clientRef.current?.close();
    clientRef.current = null;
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
        {!localHostReady && <div className="mt-6 rounded-xl border border-amber-300/20 bg-amber-300/[0.05] p-4 text-left text-xs leading-5 text-amber-100/80">{checkingHost ? "Checking local host…" : "This page is not being served by Blitz Share Local Host. Start the local host helper and open this same page using its trusted LAN HTTPS address. The public website preview cannot host a local Wi-Fi session."}</div> }

        {role === "idle" ? (
          <div className="mt-8 rounded-3xl border border-white/10 bg-white/[0.025] p-6 sm:p-8">
            <label className="text-sm font-medium text-slate-300" htmlFor="local-name">Your display name</label>
            <input id="local-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={48} placeholder="e.g. Basheer's laptop" className="mt-2 w-full rounded-xl border border-white/10 bg-black/30 px-4 py-3 text-sm outline-none focus:border-lime-300/50" />
            {joinToken ? (
              <>
                <p className="mt-6 text-sm font-semibold">Join this local host</p>
                <p className="mt-1 text-xs text-slate-500">You opened a local invitation. Enter your name and request access.</p>
                <button onClick={() => void join()} disabled={!name.trim() || !localHostReady} className="mt-4 w-full rounded-xl bg-lime-300 px-5 py-3 text-sm font-semibold text-slate-950 disabled:opacity-40">Request to join</button>
              </>
            ) : (
              <>
                <p className="mt-6 text-xs leading-5 text-slate-500">Start the host on a computer connected to the Wi-Fi network. Keep that device online while sharing.</p>
                <button onClick={() => void startHost()} disabled={!name.trim() || !localHostReady} className="mt-4 w-full rounded-xl bg-lime-300 px-5 py-3 text-sm font-semibold text-slate-950 disabled:opacity-40">Start local host</button>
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
            {role === "participant" && <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 text-sm text-slate-300">You are connected to the local lobby. The host coordinates access; file transfer will use direct peer connections in the next stage.</div>}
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
              {peers.map((peer) => <div key={peer.id} className="mt-3 flex items-center gap-3 rounded-xl border border-white/10 bg-black/20 px-3 py-3 text-sm"><span className="size-2 rounded-full bg-lime-300" />{peer.name}{peer.kind === "host" ? " · host" : ""}</div>)}
            </div>
            <button onClick={disconnect} className="flex items-center gap-2 text-xs text-slate-500 hover:text-white"><X size={14} /> Disconnect local lobby</button>
          </div>
        )}

        {error && <div role="alert" className="mt-5 rounded-xl border border-red-400/20 bg-red-400/[0.06] px-4 py-3 text-sm text-red-200">{error}</div>}
        <div className="mt-8 rounded-xl border border-amber-300/15 bg-amber-300/[0.04] p-4 text-xs leading-5 text-amber-100/80">Preview: this milestone implements the local lobby only. Direct file-transfer connections and trusted HTTPS certificate setup are still in progress. Do not use this preview to transfer files yet.</div>
      </section>
    </main>
  );
}

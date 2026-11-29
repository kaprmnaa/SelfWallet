import { useEffect, useState, type FormEvent } from "react";
import { m } from "framer-motion";
import { ArrowSquareOut, ClockCounterClockwise } from "@phosphor-icons/react";
import { explorerTx, kindOf, type ChainConfig } from "../lib/chains";
import { useSettings } from "../context/SettingsContext";
import { shortAddr, timeAgo, trimAmount } from "../lib/format";
import CoinIcon from "./CoinIcon";
import type { HistorySyncState } from "../history/useHistorySync";
import { useOnchainHistory, type OnchainHistoryState } from "../history/useOnchainHistory";
import type { SyncState } from "../goals/sync";
import { findContact } from "../contacts/logic";
import { useContacts } from "../contacts/store";
import { Button, Field, inputCls, StatusDot, spring } from "./ui";
import type { Account } from "../lib/vault";
import { getHistoryApiKey, setHistoryApiKey } from "../history/apiKey";

const LABEL = { pending: "Menunggu", success: "Berhasil", failed: "Gagal" } as const;
const TONE = { pending: "warn", success: "ok", failed: "bad" } as const;

function SyncLine({ status, h }: { status: SyncState["status"]; h: HistorySyncState }) {
  if (status === "off") return null;
  let tone: "ok" | "warn" | "bad" = "ok";
  let text = "Tersimpan terenkripsi · terlihat di semua perangkat";
  if (status === "signed-out") {
    tone = "warn";
    text = "Riwayat dimuat dari blockchain; email hanya diperlukan untuk sinkron lintas perangkat";
  } else if (status === "connecting" || h.status === "syncing" || h.status === "off") {
    tone = "warn";
    text = "Menyinkronkan…";
  } else if (status === "error" || h.status === "error") {
    tone = "bad";
    text = h.message ?? "Sinkron riwayat gagal";
  }
  return (
    <p className="mb-4 flex items-center gap-2 text-xs text-zinc-500" role="status">
      <StatusDot tone={tone} still />
      {text}
    </p>
  );
}

export default function HistoryPanel({
  chain,
  address,
  syncStatus,
  hsync,
  account,
}: {
  chain: ChainConfig;
  address: string;
  account: Account;
  syncStatus: SyncState["status"];
  hsync: HistorySyncState;
}) {
  const { history } = useSettings();
  const contacts = useContacts();
  const [savedApiKey, setSavedApiKey] = useState("");
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [apiKeyError, setApiKeyError] = useState("");
  useEffect(() => {
    setSavedApiKey("");
    setApiKeyDraft("");
    setApiKeyError("");
    if (chain.chainId !== 56) return;
    try {
      const key = getHistoryApiKey(chain.chainId);
      setSavedApiKey(key);
      setApiKeyDraft(key);
    } catch (error) {
      setApiKeyError(error instanceof Error ? error.message : "API key riwayat tidak bisa dibaca.");
    }
  }, [chain.chainId]);
  const apiKey = chain.chainId === 56 ? savedApiKey : "";
  const onchain = useOnchainHistory(chain, account, address, apiKey);
  const items = history.filter((h) => h.chainId === chain.chainId && h.from === address);

  function saveApiKey(event: FormEvent) {
    event.preventDefault();
    setApiKeyError("");
    try {
      setHistoryApiKey(chain.chainId, apiKeyDraft);
      setSavedApiKey(apiKeyDraft.trim());
    } catch (error) {
      setApiKeyError(error instanceof Error ? error.message : "API key tidak bisa disimpan.");
    }
  }

  function clearApiKey() {
    try {
      setHistoryApiKey(chain.chainId, "");
      setSavedApiKey("");
      setApiKeyDraft("");
      setApiKeyError("");
    } catch (error) {
      setApiKeyError(error instanceof Error ? error.message : "API key tidak bisa dihapus.");
    }
  }

  const bscScanKeyForm = chain.chainId === 56 ? (
    <BscScanKeyForm
      value={apiKeyDraft}
      error={apiKeyError}
      saved={!!savedApiKey}
      onChange={setApiKeyDraft}
      onSave={saveApiKey}
      onClear={clearApiKey}
    />
  ) : null;

  if (items.length === 0) {
    return (
      <div>
      <SyncLine status={syncStatus} h={hsync} />
      {bscScanKeyForm}
      <OnchainLine state={onchain} />
      <div className="flex items-start gap-4 border-y border-white/[0.06] py-8">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl border border-white/10 text-zinc-500">
          <ClockCounterClockwise />
        </span>
        <div>
          <p className="text-sm text-zinc-200">
            {onchain.status === "loading" ? `Memuat riwayat ${chain.name}…` : `Belum ada transaksi di ${chain.name}`}
          </p>
          <p className="mt-1 text-sm text-zinc-500">
            {onchain.status === "error" ? "Riwayat lama dapat dipulihkan otomatis jika explorer jaringan ini mendukung indeks transaksi." : "Riwayat transaksi dimuat dari blockchain secara otomatis."}
          </p>
        </div>
      </div>
      </div>
    );
  }

  return (
    <div>
    <SyncLine status={syncStatus} h={hsync} />
    {bscScanKeyForm}
    <OnchainLine state={onchain} />
    <m.ul
      initial="hidden"
      animate="show"
      variants={{ hidden: {}, show: { transition: { staggerChildren: 0.05 } } }}
      className="divide-y divide-white/[0.06] border-y border-white/[0.06]"
    >
      {items.map((h) => (
        <m.li
          key={`${h.hash}:${h.eventId ?? ""}`}
          layout
          variants={{ hidden: { opacity: 0, y: 12 }, show: { opacity: 1, y: 0, transition: spring } }}
          className="flex items-center justify-between gap-4 py-4"
        >
          <div className="flex min-w-0 items-center gap-4">
            <CoinIcon symbol={h.symbol} size={36} />
            <div className="min-w-0">
              <p className="truncate text-sm text-zinc-100">
                <span className="font-mono">
                  {trimAmount(h.amount, 8)} {h.symbol}
                </span>{" "}
                <span className="text-zinc-500">
                  {h.direction === "incoming" ? "dari " : "ke "}
                  {findContact(contacts, kindOf(chain), h.to)?.name ?? shortAddr(h.to)}
                </span>
              </p>
              <p className="flex items-center gap-2 text-xs text-zinc-500">
                <StatusDot tone={TONE[h.status]} still={h.status !== "pending"} />
                {LABEL[h.status]} · {timeAgo(h.ts)}
              </p>
            </div>
          </div>
          {chain.explorer && (
<a
            href={explorerTx(chain, h.hash) ?? "#"}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Buka di explorer"
            className="grid size-8 shrink-0 place-items-center rounded-lg text-zinc-500 transition-colors duration-300 hover:bg-white/5 hover:text-zinc-200"
          >
            <ArrowSquareOut />
          </a>
)}
        </m.li>
      ))}
    </m.ul>
    </div>
  );
}

function BscScanKeyForm({
  value,
  error,
  saved,
  onChange,
  onSave,
  onClear,
}: {
  value: string;
  error: string;
  saved: boolean;
  onChange: (value: string) => void;
  onSave: (event: FormEvent) => void;
  onClear: () => void;
}) {
  return (
    <form onSubmit={onSave} className="mb-4 grid gap-3 rounded-xl border border-white/10 bg-white/[0.02] p-4">
      <Field
        label="API key BscScan (opsional)"
        hint="Diperlukan untuk riwayat BNB Chain. Disimpan di browser ini dan dikirim ke API Etherscan bersama alamat wallet. Jangan masukkan private key."
        error={error}
      >
        <input
          type="password"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          autoComplete="off"
          spellCheck={false}
          className={`${inputCls} font-mono`}
        />
      </Field>
      <div className="flex gap-3">
        <Button type="submit" disabled={!value.trim()}>Simpan & muat ulang</Button>
        <Button type="button" variant="ghost" disabled={!saved} onClick={onClear}>Hapus key</Button>
      </div>
    </form>
  );
}

function OnchainLine({ state }: { state: OnchainHistoryState }) {
  if (state.status === "loading") {
    return <p className="mb-4 text-xs text-zinc-500" role="status">Memeriksa transaksi publik di jaringan…</p>;
  }
  if (state.status === "error") {
    return <p className="mb-4 text-xs text-amber-300/80" role="status">Riwayat otomatis belum tersedia: {state.message}</p>;
  }
  return <p className="mb-4 text-xs text-zinc-500" role="status">Riwayat on-chain diperbarui otomatis · {state.count} transaksi ditemukan. Alamat wallet dikirim ke explorer/RPC publik jaringan ini.</p>;
}

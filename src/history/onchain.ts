import { formatUnits } from "ethers";
import type { Account } from "../lib/vault";
import { kindOf, type ChainConfig } from "../lib/chains";
import { scanBtc } from "../chains/bitcoin/account";
import { addressTransactions, type EsploraTx } from "../chains/bitcoin/esplora";
import { solAccount } from "../core/derive";
import { solRpc } from "../chains/solana/rpc";
import type { HistoryItem } from "../context/SettingsContext";

const HISTORY_LIMIT = 300;
const SOL_LIMIT = 50;
const BLOCKSCOUT_BY_CHAIN: Record<number, string> = {
  1: "https://eth.blockscout.com",
  10: "https://explorer.optimism.io",
  137: "https://polygon.blockscout.com",
  42161: "https://arbitrum.blockscout.com",
  8453: "https://base.blockscout.com",
  84532: "https://base-sepolia.blockscout.com",
  11155111: "https://eth-sepolia.blockscout.com",
};

async function getJson<T>(url: string): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetch(url, { signal: controller.signal, referrerPolicy: "no-referrer" });
    if (!response.ok) throw new Error(`${new URL(url).hostname}: HTTP ${response.status}`);
    return (await response.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

function amountOf(value: unknown, decimals: unknown): string | null {
  try {
    if (typeof value !== "string" && typeof value !== "number") return null;
    const digits = Number(decimals);
    if (!Number.isInteger(digits) || digits < 0 || digits > 36) return null;
    return formatUnits(BigInt(value), digits);
  } catch {
    return null;
  }
}

function millis(value: unknown): number {
  const parsedDate = typeof value === "string" && !/^\d+(\.\d+)?$/.test(value) ? Date.parse(value) : NaN;
  const n = Number.isFinite(parsedDate) ? parsedDate : typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return Date.now();
  return n < 10_000_000_000 ? n * 1000 : n;
}

type EvmRecord = {
  hash?: string;
  from?: string | { hash?: string };
  to?: string | { hash?: string };
  value?: string;
  timeStamp?: string | number;
  timestamp?: string;
  isError?: string;
  txreceipt_status?: string;
  status?: string;
  traceId?: string;
  logIndex?: string | number;
  tokenSymbol?: string;
  tokenDecimal?: string | number;
  tokenName?: string;
  total?: { value?: string; decimals?: string | number };
  token?: { symbol?: string; decimals?: string | number };
  transaction_hash?: string;
};

function evmAddress(value: EvmRecord["from"]): string {
  return typeof value === "string" ? value : value?.hash ?? "";
}

function evmItem(
  row: EvmRecord,
  chain: ChainConfig,
  owner: string,
  eventId?: string,
  token?: { value: unknown; decimals: unknown; symbol?: string },
): HistoryItem | null {
  const hash = row.hash ?? row.transaction_hash;
  const from = evmAddress(row.from);
  const to = evmAddress(row.to);
  if (!hash || !/^0x[0-9a-f]{64}$/i.test(hash) || !from || !to) return null;
  const value = token?.value ?? row.value ?? row.total?.value;
  const decimals = token?.decimals ?? (token ? row.tokenDecimal ?? row.token?.decimals : 18);
  const failed = row.isError === "1" || row.txreceipt_status === "0" || row.status === "error";
  const rawValue = String(value ?? "0");
  if (!/^\d+$/.test(rawValue)) return null;
  if (!token && /^0+$/.test(rawValue) && !failed) return null;
  const amount = amountOf(value ?? "0", decimals ?? 18);
  if (amount === null) return null;
  const symbol = (token?.symbol ?? row.tokenSymbol ?? chain.symbol).trim().slice(0, 16) || chain.symbol;
  const index = row.logIndex ?? row.traceId;
  return {
    hash,
    chainId: chain.chainId,
    from: owner,
    to: from.toLowerCase() === owner.toLowerCase() ? to : from,
    amount,
    symbol,
    ts: millis(row.timeStamp ?? row.timestamp),
    status: failed ? "failed" : "success",
    direction: from.toLowerCase() === owner.toLowerCase() ? "outgoing" : "incoming",
    ...(eventId ? { eventId } : index !== undefined ? { eventId: `event-${String(index).replace(/[^A-Za-z0-9_-]/g, "")}` } : {}),
  };
}

type EtherscanResponse = { status?: string; message?: string; result?: EvmRecord[] | string };

function extractEtherscan(response: EtherscanResponse, action: string): EvmRecord[] {
  if (Array.isArray(response.result)) return response.result;
  if (response.status === "0" && /no transactions found/i.test(response.message ?? "")) return [];
  if (response.status === "0" && response.result === "No transactions found") return [];
  throw new Error(`${action}: ${String(response.result ?? response.message ?? "jawaban API tidak dikenal")}`);
}

async function routeScanAction(chain: ChainConfig, owner: string, action: string): Promise<EvmRecord[]> {
  const network = chain.testnet ? "testnet" : "mainnet";
  const url = new URL(`https://api.routescan.io/v2/network/${network}/evm/${chain.chainId}/etherscan/api`);
  url.searchParams.set("module", "account");
  url.searchParams.set("action", action);
  url.searchParams.set("address", owner);
  url.searchParams.set("page", "1");
  url.searchParams.set("offset", String(HISTORY_LIMIT));
  url.searchParams.set("sort", "desc");
  url.searchParams.set("startblock", "0");
  url.searchParams.set("endblock", "999999999");
  return extractEtherscan(await getJson<EtherscanResponse>(url.toString()), action);
}

async function etherscanV2Action(chain: ChainConfig, owner: string, action: string, apiKey: string): Promise<EvmRecord[]> {
  const url = new URL("https://api.etherscan.io/v2/api");
  url.searchParams.set("chainid", String(chain.chainId));
  url.searchParams.set("module", "account");
  url.searchParams.set("action", action);
  url.searchParams.set("address", owner);
  url.searchParams.set("page", "1");
  url.searchParams.set("offset", String(HISTORY_LIMIT));
  url.searchParams.set("sort", "desc");
  url.searchParams.set("startblock", "0");
  url.searchParams.set("endblock", "999999999");
  url.searchParams.set("apikey", apiKey);
  return extractEtherscan(await getJson<EtherscanResponse>(url.toString()), action);
}

async function blockscoutAction(base: string, owner: string, action: "transactions" | "token-transfers"): Promise<EvmRecord[]> {
  const url = new URL(`${base.replace(/\/+$/, "")}/api/v2/addresses/${owner}/${action}`);
  const response = await getJson<{ items?: EvmRecord[] }>(url.toString());
  if (!Array.isArray(response.items)) throw new Error("API riwayat explorer tidak dikenal.");
  return response.items;
}

async function evmHistory(chain: ChainConfig, owner: string, apiKey: string): Promise<HistoryItem[]> {
  const itemsFromRecords = (records: EvmRecord[]) => {
    const items = records.map((r) => {
      const isToken = !!(r.tokenSymbol || r.tokenDecimal || r.total);
      return evmItem(
        r,
        chain,
        owner,
        isToken ? `log-${String(r.logIndex ?? records.indexOf(r))}` : undefined,
        isToken
          ? {
              value: r.value ?? r.total?.value,
              decimals: r.tokenDecimal ?? r.total?.decimals ?? r.token?.decimals,
              symbol: r.tokenSymbol ?? r.token?.symbol,
            }
          : undefined,
      );
    });
    return dedupe(singleEventIds(items.filter((x): x is HistoryItem => !!x)));
  };
  const load = async (action: string) => routeScanAction(chain, owner, action);
  const result = await Promise.allSettled([load("txlist"), load("txlistinternal"), load("tokentx")]);
  const records = result.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  if (records.length > 0 || result.some((r) => r.status === "fulfilled")) {
    return itemsFromRecords(records);
  }

  const keyErrors: string[] = [];
  if (apiKey) {
    const keyResult = await Promise.allSettled(
      ["txlist", "txlistinternal", "tokentx"].map((action) => etherscanV2Action(chain, owner, action, apiKey)),
    );
    const keyRecords = keyResult.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
    if (keyRecords.length > 0 || keyResult.some((r) => r.status === "fulfilled")) return itemsFromRecords(keyRecords);
    keyErrors.push(
      ...keyResult
        .filter((r): r is PromiseRejectedResult => r.status === "rejected")
        .map((r) => (r.reason instanceof Error ? r.reason.message : String(r.reason))),
    );
  }

  const bases = [...new Set([chain.explorer, BLOCKSCOUT_BY_CHAIN[chain.chainId]].filter((x): x is string => !!x))];
  const scoutErrors: string[] = [];
  for (const base of bases) {
    const blockscout = await Promise.allSettled([
      blockscoutAction(base, owner, "transactions"),
      blockscoutAction(base, owner, "token-transfers"),
    ]);
    const scoutRows = blockscout.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
    if (scoutRows.length > 0 || blockscout.some((r) => r.status === "fulfilled")) {
      return dedupe(
        singleEventIds(scoutRows
          .map((r) => {
            const token = r.total || r.token
              ? {
                  value: r.total?.value ?? r.value,
                  decimals: r.total?.decimals ?? r.token?.decimals,
                  symbol: r.token?.symbol ?? r.tokenSymbol,
                }
              : undefined;
            return evmItem(r, chain, owner, token ? `log-${String(r.logIndex ?? scoutRows.indexOf(r))}` : undefined, token);
          })
          .filter((x): x is HistoryItem => !!x)),
      );
    }
    scoutErrors.push(
      `${new URL(base).hostname}: ${blockscout
        .filter((r): r is PromiseRejectedResult => r.status === "rejected")
        .map((r) => (r.reason instanceof Error ? r.reason.message : String(r.reason)))
        .join(" · ")}`,
    );
  }
  const errors = [...result]
    .filter((r): r is PromiseRejectedResult => r.status === "rejected")
    .map((r) => (r.reason instanceof Error ? r.reason.message : String(r.reason)));
  const hint = chain.chainId === 56
    ? ` BNB Chain tidak diindeks Routescan; tambahkan API key BscScan/Etherscan yang memiliki akses BNB.${keyErrors.length ? ` Respons API key: ${keyErrors.slice(0, 1).join("")}` : ""}`
    : "";
  throw new Error(`Riwayat EVM tidak tersedia. Routescan: ${errors.slice(0, 2).join(" · ") || "tidak ada data"}; explorer: ${scoutErrors.join(" · ") || "tidak dikonfigurasi"}.${hint}`);
}

function singleEventIds(items: HistoryItem[]): HistoryItem[] {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item.hash, (counts.get(item.hash) ?? 0) + 1);
  return items.map((item) => (counts.get(item.hash) === 1 ? { ...item, eventId: undefined } : item));
}

async function bitcoinHistory(chain: ChainConfig, account: Account, owner: string): Promise<HistoryItem[]> {
  const scan = await scanBtc(chain, account);
  if (!scan) throw new Error("Wallet Bitcoin memerlukan recovery phrase.");
  const addresses = new Set(scan.usedAddresses);
  const allTxs = new Map<string, EsploraTx>();
  for (const address of addresses) {
    let page = await addressTransactions(chain, address);
    while (page.length > 0 && allTxs.size < HISTORY_LIMIT) {
      for (const tx of page) allTxs.set(tx.txid, tx);
      if (page.length < 25) break;
      page = await addressTransactions(chain, address, page[page.length - 1].txid);
    }
  }
  const items: HistoryItem[] = [];
  for (const tx of allTxs.values()) {
    const inputValue = tx.vin.reduce((sum, input) => sum + (input.prevout?.scriptpubkey_address && addresses.has(input.prevout.scriptpubkey_address) ? input.prevout.value ?? 0 : 0), 0);
    const walletOutput = tx.vout.reduce((sum, output) => sum + (output.scriptpubkey_address && addresses.has(output.scriptpubkey_address) ? output.value : 0), 0);
    const net = walletOutput - inputValue;
    if (net === 0) continue;
    const outgoing = net < 0;
    const externalAmount = outgoing
      ? tx.vout.reduce((sum, output) => sum + (!output.scriptpubkey_address || !addresses.has(output.scriptpubkey_address) ? output.value : 0), 0)
      : walletOutput;
    const counterparty = outgoing
      ? tx.vout.find((output) => output.scriptpubkey_address && !addresses.has(output.scriptpubkey_address))?.scriptpubkey_address
      : tx.vin.find((input) => input.prevout?.scriptpubkey_address && !addresses.has(input.prevout.scriptpubkey_address))?.prevout?.scriptpubkey_address;
    items.push({
      hash: tx.txid,
      chainId: chain.chainId,
      from: owner,
      to: counterparty ?? "Transaksi wallet",
      amount: formatUnits(BigInt(externalAmount), 8),
      symbol: chain.symbol,
      ts: tx.status.confirmed ? millis(tx.status.block_time) : Date.now(),
      status: tx.status.confirmed ? "success" : "pending",
      direction: outgoing ? "outgoing" : "incoming",
    });
  }
  return [...items].sort((a, b) => b.ts - a.ts).slice(0, HISTORY_LIMIT);
}

type SolSignature = { signature: string; blockTime?: number | null; err?: unknown };
type SolTransaction = {
  transaction?: { message?: { accountKeys?: (string | { pubkey?: string })[]; instructions?: SolInstruction[] } };
  meta?: {
    err?: unknown;
    preBalances?: number[];
    postBalances?: number[];
    preTokenBalances?: { owner?: string; mint: string; uiTokenAmount?: { amount?: string; decimals?: number } }[];
    postTokenBalances?: { owner?: string; mint: string; uiTokenAmount?: { amount?: string; decimals?: number } }[];
    innerInstructions?: { instructions?: SolInstruction[] }[];
  };
};
type SolInstruction = { program?: string; parsed?: { type?: string; info?: Record<string, unknown> } };

async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R[]>): Promise<R[]> {
  const output: R[][] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        output[index] = await fn(items[index]);
      }
    }),
  );
  return output.flat();
}

async function solanaHistory(chain: ChainConfig, owner: string): Promise<HistoryItem[]> {
  const signatures = await solRpc<SolSignature[]>(chain, "getSignaturesForAddress", [owner, { limit: SOL_LIMIT, commitment: "confirmed" }]);
  return mapLimit(signatures, 3, async (sig) => {
    const tx = await solRpc<SolTransaction | null>(chain, "getTransaction", [
      sig.signature,
      { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" },
    ]);
    if (!tx?.meta || !tx.transaction?.message) return [];
    const keys = (tx.transaction.message.accountKeys ?? []).map((key) => (typeof key === "string" ? key : key.pubkey ?? ""));
    const ownerIndex = keys.indexOf(owner);
    const failed = !!sig.err || tx.meta.err != null;
    const instructions = [
      ...(tx.transaction.message.instructions ?? []),
      ...(tx.meta.innerInstructions ?? []).flatMap((inner) => inner.instructions ?? []),
    ];
    const items: HistoryItem[] = [];
    instructions.forEach((instruction, index) => {
      const info = instruction.parsed?.info;
      if (!info || instruction.program !== "system" || instruction.parsed?.type !== "transfer") return;
      const source = String(info.source ?? "");
      const destination = String(info.destination ?? "");
      if (source !== owner && destination !== owner) return;
      const amount = amountOf(info.lamports ?? "0", 9);
      if (amount === null) return;
      items.push({
        hash: sig.signature,
        ...(instructions.filter((candidate) => candidate.program === "system" && candidate.parsed?.type === "transfer").length > 1
          ? { eventId: `transfer-${index}` }
          : {}),
        chainId: chain.chainId,
        from: owner,
        to: source === owner ? destination : source,
        amount,
        symbol: chain.symbol,
        ts: millis(sig.blockTime),
        status: failed ? "failed" : "success",
        direction: source === owner ? "outgoing" : "incoming",
      });
    });

    const pre = tx.meta.preTokenBalances ?? [];
    const post = tx.meta.postTokenBalances ?? [];
    const mints = new Set([...pre, ...post].filter((b) => b.owner === owner).map((b) => b.mint));
    for (const mint of mints) {
      const before = pre.filter((b) => b.owner === owner && b.mint === mint).reduce((sum, b) => sum + BigInt(b.uiTokenAmount?.amount ?? "0"), 0n);
      const afterRows = post.filter((b) => b.owner === owner && b.mint === mint);
      const after = afterRows.reduce((sum, b) => sum + BigInt(b.uiTokenAmount?.amount ?? "0"), 0n);
      const delta = after - before;
      if (delta === 0n) continue;
      const decimals = afterRows[0]?.uiTokenAmount?.decimals ?? pre.find((b) => b.owner === owner && b.mint === mint)?.uiTokenAmount?.decimals ?? 0;
      const amount = amountOf((delta < 0n ? -delta : delta).toString(), decimals);
      if (amount === null) continue;
      items.push({
        hash: sig.signature,
        eventId: `token-${mint.slice(0, 50)}`,
        chainId: chain.chainId,
        from: owner,
        to: mint,
        amount,
        symbol: `SPL-${mint.slice(0, 5)}`,
        ts: millis(sig.blockTime),
        status: failed ? "failed" : "success",
        direction: delta < 0n ? "outgoing" : "incoming",
      });
    }

    if (items.length === 0 && failed) {
      const accountIndex = ownerIndex;
      const delta =
        accountIndex >= 0
          ? (tx.meta.postBalances?.[accountIndex] ?? 0) - (tx.meta.preBalances?.[accountIndex] ?? 0)
          : 0;
      items.push({
        hash: sig.signature,
        chainId: chain.chainId,
        from: owner,
        to: keys.find((key) => key && key !== owner) ?? owner,
        amount: amountOf(String(Math.abs(delta)), 9) ?? "0",
        symbol: chain.symbol,
        ts: millis(sig.blockTime),
        status: "failed",
        direction: "outgoing",
      });
    }
    return items;
  });
}

type BlockbookTx = {
  txid?: string;
  value?: string;
  valueIn?: string;
  confirmations?: number;
  blockTime?: number;
  vin?: { addresses?: string[] }[];
  vout?: { addresses?: string[] }[];
};

function blockbookItem(tx: BlockbookTx, chain: ChainConfig, owner: string): HistoryItem | null {
  if (!tx.txid || !/^[0-9a-f]{64}$/i.test(tx.txid)) return null;
  const outgoing = (tx.vin ?? []).some((input) => input.addresses?.includes(owner));
  const counterpart = outgoing
    ? tx.vout?.flatMap((output) => output.addresses ?? []).find((address) => address !== owner)
    : tx.vin?.flatMap((input) => input.addresses ?? []).find((address) => address !== owner);
  const amount = String(tx.value ?? "0");
  if (!/^\d+(\.\d+)?$/.test(amount)) return null;
  return {
    hash: tx.txid,
    chainId: chain.chainId,
    from: owner,
    to: counterpart ?? "Transaksi wallet",
    amount,
    symbol: chain.symbol,
    ts: millis(tx.blockTime),
    status: Number(tx.confirmations ?? 0) > 0 ? "success" : "pending",
    direction: outgoing ? "outgoing" : "incoming",
  };
}

type BlockchairTx = {
  transaction?: { hash?: string; time?: string; block_id?: number; balance_change?: number };
  inputs?: { recipient?: string; value?: number }[];
  outputs?: { recipient?: string; value?: number }[];
};

async function blockchairHistory(chain: ChainConfig, base: string, owner: string): Promise<HistoryItem[]> {
  const url = new URL(base);
  const root = url.pathname.replace(/\/+$/, "");
  url.pathname = `${root}/dashboards/address/${owner}`;
  url.searchParams.set("transaction_details", "true");
  url.searchParams.set("limit", String(HISTORY_LIMIT));
  const addressResponse = await getJson<{ data?: Record<string, { transactions?: (string | BlockchairTx)[] }> }>(url.toString());
  const addressData = addressResponse.data?.[owner];
  if (!addressData) return [];
  let transactions: BlockchairTx[] = addressData.transactions?.filter((x): x is BlockchairTx => typeof x === "object") ?? [];
  const hashes = (addressData.transactions ?? []).filter((x): x is string => typeof x === "string").slice(0, HISTORY_LIMIT);
  if (hashes.length > 0) {
    const detailUrl = new URL(base);
    detailUrl.pathname = `${root}/dashboards/transactions/${hashes.join(",")}`;
    const detail = await getJson<{ data?: Record<string, BlockchairTx> }>(detailUrl.toString());
    transactions = [...transactions, ...Object.values(detail.data ?? {})];
  }
  return transactions.flatMap((row) => {
    const tx = row.transaction;
    const hash = tx?.hash;
    if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) return [];
    const inputs = row.inputs ?? [];
    const outputs = row.outputs ?? [];
    const incoming = !inputs.some((input) => input.recipient === owner);
    const value = incoming
      ? outputs.filter((output) => output.recipient === owner).reduce((sum, output) => sum + (output.value ?? 0), 0)
      : outputs.filter((output) => output.recipient !== owner).reduce((sum, output) => sum + (output.value ?? 0), 0);
    const other = incoming
      ? inputs.find((input) => input.recipient !== owner)?.recipient
      : outputs.find((output) => output.recipient !== owner)?.recipient;
    const amount = amountOf(String(value), 8);
    if (amount === null) return [];
    return [{
      hash,
      chainId: chain.chainId,
      from: owner,
      to: other ?? "Transaksi wallet",
      amount,
      symbol: chain.symbol,
      ts: millis(tx?.time),
      status: Number(tx?.block_id ?? 0) > 0 ? "success" as const : "pending" as const,
      direction: incoming ? "incoming" as const : "outgoing" as const,
    }];
  });
}

async function zcashHistory(chain: ChainConfig, owner: string): Promise<HistoryItem[]> {
  const failures: string[] = [];
  for (const base of chain.rpcUrls) {
    try {
      const host = new URL(base).hostname;
      if (host === "blockchair.com" || host.endsWith(".blockchair.com")) {
        return await blockchairHistory(chain, base, owner);
      }
      if (host === "gateway.tatum.io" || host.endsWith(".gateway.tatum.io")) continue;
      const url = new URL(base);
      url.pathname = `${url.pathname.replace(/\/+$/, "")}/api/v2/address/${owner}`;
      url.searchParams.set("details", "txs");
      url.searchParams.set("page", "1");
      const response = await getJson<{ transactions?: BlockbookTx[] }>(url.toString());
      if (!Array.isArray(response.transactions)) throw new Error("Endpoint tidak menyediakan API riwayat Blockbook.");
      return response.transactions.slice(0, HISTORY_LIMIT).flatMap((tx) => {
        const item = blockbookItem(tx, chain, owner);
        return item ? [item] : [];
      });
    } catch (e) {
      failures.push(e instanceof Error ? e.message : String(e));
    }
  }
  throw new Error(`Riwayat Zcash tidak tersedia dari endpoint yang dipilih: ${failures.slice(0, 2).join(" · ")}`);
}

function dedupe(items: HistoryItem[]): HistoryItem[] {
  const map = new Map<string, HistoryItem>();
  for (const item of items) map.set(`${item.hash}:${item.eventId ?? ""}`, item);
  return [...map.values()].sort((a, b) => b.ts - a.ts).slice(0, HISTORY_LIMIT);
}

/** Muat transaksi publik untuk wallet ini; tidak memerlukan akun/email lama. */
export async function fetchOnchainHistory(chain: ChainConfig, account: Account, owner: string, apiKey = ""): Promise<HistoryItem[]> {
  const kind = kindOf(chain);
  if (kind === "btc") return bitcoinHistory(chain, account, owner);
  if (kind === "sol") return solanaHistory(chain, owner);
  if (kind === "zec") return zcashHistory(chain, owner);
  return evmHistory(chain, owner, apiKey);
}

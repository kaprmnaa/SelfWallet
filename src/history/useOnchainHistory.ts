import { useEffect, useState } from "react";
import type { Account } from "../lib/vault";
import type { ChainConfig } from "../lib/chains";
import { useVisibleInterval } from "../lib/visibility";
import { useSettings } from "../context/SettingsContext";
import { fetchOnchainHistory } from "./onchain";

export type OnchainHistoryState =
  | { status: "loading" }
  | { status: "ready"; count: number }
  | { status: "error"; message: string };

export function useOnchainHistory(chain: ChainConfig, account: Account, owner: string, apiKey = ""): OnchainHistoryState {
  const { mergeHistory } = useSettings();
  const [state, setState] = useState<OnchainHistoryState>({ status: "loading" });
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!owner) {
      setState({ status: "error", message: "Alamat wallet belum tersedia." });
      return;
    }
    let active = true;
    setState({ status: "loading" });
    fetchOnchainHistory(chain, account, owner, apiKey)
      .then((items) => {
        if (!active) return;
        mergeHistory(items);
        setState({ status: "ready", count: items.length });
      })
      .catch((error: unknown) => {
        if (active) setState({ status: "error", message: error instanceof Error ? error.message : "Riwayat on-chain gagal dimuat." });
      });
    return () => {
      active = false;
    };
  }, [chain, account, owner, apiKey, tick, mergeHistory]);

  useVisibleInterval(() => setTick((current) => current + 1), 90_000);
  return state;
}

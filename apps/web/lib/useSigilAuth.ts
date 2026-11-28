"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import bs58 from "bs58";
import { api, ApiError, errorMessage } from "./api";
import type { Me } from "./types";

type Session = { wallet: string; token: string };
type Loaded = { wallet: string; me: Me };

export function useSigilAuth() {
  const { publicKey, signMessage } = useWallet();
  const wallet = publicKey?.toBase58() ?? null;

  const [session, setSession] = useState<Session | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Async work started for one wallet must not apply to another, so every
  // completion checks this ref before touching state.
  const walletRef = useRef(wallet);
  walletRef.current = wallet;

  // Only expose state that belongs to the wallet currently connected. This is
  // what stops the previous wallet's dashboard lingering after a switch: the
  // old values may still be in state, but they are never returned for the new
  // wallet.
  const token = session && session.wallet === wallet ? session.token : null;
  const me = loaded && loaded.wallet === wallet ? loaded.me : null;

  const remember = useCallback(
    (value: string | null) => {
      if (!wallet) {
        setSession(null);
        return;
      }
      setSession(value ? { wallet, token: value } : null);
      const key = `sigil.token.${wallet}`;
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
    },
    [wallet]
  );

  useEffect(() => {
    // The connected wallet changed (or was disconnected). Drop the previous
    // wallet's transient state and load whatever this wallet has stored.
    setError(null);
    setBusy(false);
    if (!wallet) {
      setSession(null);
      return;
    }
    const stored = localStorage.getItem(`sigil.token.${wallet}`);
    setSession(stored ? { wallet, token: stored } : null);
  }, [wallet]);

  const refresh = useCallback(async () => {
    const active = session;
    if (!active) return;
    try {
      const result = await api<Me>("/api/v1/issuers/me", {
        token: active.token,
      });
      if (walletRef.current !== active.wallet) return;
      setLoaded({ wallet: active.wallet, me: result });
    } catch (err) {
      if (walletRef.current !== active.wallet) return;
      if (err instanceof ApiError && err.status === 401) {
        remember(null);
        setLoaded(null);
      } else {
        setError(errorMessage(err));
      }
    }
  }, [session, remember]);

  useEffect(() => {
    if (token) void refresh();
  }, [token, refresh]);

  const signIn = useCallback(async () => {
    if (!wallet) throw new Error("Connect a wallet first.");
    if (!signMessage) throw new Error("This wallet cannot sign messages.");
    const signingWallet = wallet;
    setBusy(true);
    setError(null);
    try {
      const challenge = await api<{ nonce: string; message: string }>(
        "/api/v1/auth/nonce",
        { body: { wallet: signingWallet } }
      );
      const signature = await signMessage(
        new TextEncoder().encode(challenge.message)
      );
      const result = await api<{ token: string; issuer: Me }>(
        "/api/v1/auth/verify",
        {
          body: {
            wallet: signingWallet,
            nonce: challenge.nonce,
            signature: bs58.encode(signature),
          },
        }
      );
      // The user may have switched wallets while the wallet was signing.
      if (walletRef.current !== signingWallet) return;
      remember(result.token);
      setLoaded({ wallet: signingWallet, me: result.issuer });
    } catch (err) {
      if (walletRef.current === signingWallet) setError(errorMessage(err));
      throw err;
    } finally {
      if (walletRef.current === signingWallet) setBusy(false);
    }
  }, [wallet, signMessage, remember]);

  const signOut = useCallback(() => {
    remember(null);
    setLoaded(null);
    setError(null);
  }, [remember]);

  return {
    token,
    me,
    busy,
    error,
    signIn,
    signOut,
    refresh,
    clearError: () => setError(null),
  };
}

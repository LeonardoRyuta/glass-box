import { createKeyPairSignerFromBytes, type KeyPairSigner } from "@solana/kit";
import { x402Client, wrapFetchWithPayment, decodePaymentResponseHeader } from "@x402/fetch";
import { ExactSvmScheme } from "@x402/svm/exact/client";
import type { X402Payer } from "./coingecko.js";
import type { Evidence } from "@glass-box/shared";

/**
 * Pays CoinGecko's x402 endpoints with USDC on Solana mainnet.
 *
 * Guard rails, enforced before anything is signed:
 *  - only the Solana mainnet "exact" scheme, only the USDC mint
 *  - only CoinGecko's payTo address (from their live 402, Dec 2026)
 *  - at most MAX_ATOMIC per call and a session budget
 * If CoinGecko rotates payTo or raises the price, calls fail closed.
 */
export const SOLANA_MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const CG_PAY_TO = "8XhngTRitTcUJMiaDJ6azw8GRSiFPpwhnmV3HYQLHUpL";
export const MAX_ATOMIC = 10_000n; // 0.01 USDC per call

export interface X402Options {
  secretKey: Uint8Array; // 64-byte Solana keypair
  rpcUrl: string; // mainnet RPC used to fetch a blockhash
  budgetAtomic: bigint; // total spend allowed for this process
  payTo?: string;
}

export class X402BudgetError extends Error {}

export async function createX402Payer(opts: X402Options): Promise<X402Payer & { address: string; spentAtomic: () => bigint }> {
  const signer: KeyPairSigner = await createKeyPairSignerFromBytes(opts.secretKey);
  const payTo = opts.payTo ?? CG_PAY_TO;
  let spent = 0n;
  let selected: { amount: string; asset: string; payTo: string; network: string } | undefined;

  const client = new x402Client()
    .register(SOLANA_MAINNET, new ExactSvmScheme(signer, { rpcUrl: opts.rpcUrl }))
    .registerPolicy((_version: number, reqs: any[]) => {
      const ok = reqs.filter(
        (r) =>
          r.scheme === "exact" &&
          r.network === SOLANA_MAINNET &&
          r.asset === USDC_MINT &&
          r.payTo === payTo &&
          BigInt(r.amount) <= MAX_ATOMIC &&
          spent + BigInt(r.amount) <= opts.budgetAtomic,
      );
      selected = ok[0];
      return ok;
    });

  const payFetch = wrapFetchWithPayment(fetch, client);

  return {
    address: signer.address,
    spentAtomic: () => spent,
    async fetch(url: string) {
      selected = undefined;
      const res = await payFetch(url, { headers: { accept: "application/json" } });
      let payment: Evidence["payment"] | undefined;
      const header = res.headers.get("PAYMENT-RESPONSE") ?? res.headers.get("X-PAYMENT-RESPONSE");
      const sel = selected as { amount: string; asset: string; payTo: string; network: string } | undefined;
      if (header && sel) {
        const receipt: any = decodePaymentResponseHeader(header);
        spent += BigInt(sel.amount);
        payment = {
          network: sel.network,
          amount: sel.amount,
          asset: sel.asset,
          payTo: sel.payTo,
          txSignature: receipt?.transaction ?? receipt?.txHash ?? undefined,
        };
      } else if (res.status === 402) {
        throw new X402BudgetError(
          `x402 payment not made for ${url} (budget ${opts.budgetAtomic}, spent ${spent}, or requirements outside policy)`,
        );
      }
      return { res, payment };
    },
  };
}

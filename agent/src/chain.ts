import {
  AccountRole,
  address,
  appendTransactionMessageInstruction,
  createNoopSigner,
  createSolanaRpc,
  createTransactionMessage,
  partiallySignTransactionMessageWithSigners,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  getProgramDerivedAddress,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type Signature,
  type TransactionSigner,
} from "@solana/kit";
import {
  PROGRAM_ID,
  decodeVault,
  decodeReceiptAccount,
  ixData,
  type Policy,
  type VaultAccount,
  type ReceiptAccount,
} from "@glass-box/shared";

const SYSTEM_PROGRAM = address("11111111111111111111111111111111");
const te = new TextEncoder();

function u64le(n: bigint): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
}

type Meta = { address: Address; role: AccountRole; signer?: TransactionSigner };
const ro = (a: Address): Meta => ({ address: a, role: AccountRole.READONLY });
const w = (a: Address): Meta => ({ address: a, role: AccountRole.WRITABLE });
const sig = (s: TransactionSigner): Meta => ({ address: s.address, role: AccountRole.READONLY_SIGNER, signer: s });
const wsig = (s: TransactionSigner): Meta => ({ address: s.address, role: AccountRole.WRITABLE_SIGNER, signer: s });

export class GlassBoxChain {
  readonly rpc: ReturnType<typeof createSolanaRpc>;
  readonly programId: Address;

  constructor(rpcUrl: string, programId: string = PROGRAM_ID) {
    this.rpc = createSolanaRpc(rpcUrl);
    this.programId = address(programId);
  }

  async vaultPda(owner: string, vaultId: bigint): Promise<Address> {
    const [pda] = await getProgramDerivedAddress({
      programAddress: this.programId,
      seeds: [te.encode("vault"), getAddressEncoder().encode(address(owner)), u64le(vaultId)],
    });
    return pda;
  }

  async receiptPda(vault: string, nonce: bigint): Promise<Address> {
    const [pda] = await getProgramDerivedAddress({
      programAddress: this.programId,
      seeds: [te.encode("receipt"), getAddressEncoder().encode(address(vault)), u64le(nonce)],
    });
    return pda;
  }

  private async accountData(addr: string): Promise<Uint8Array | undefined> {
    const { value } = await this.rpc.getAccountInfo(address(addr), { encoding: "base64", commitment: "confirmed" }).send();
    if (!value) return undefined;
    return Uint8Array.from(Buffer.from(value.data[0], "base64"));
  }

  async fetchVault(vault: string): Promise<VaultAccount | undefined> {
    const d = await this.accountData(vault);
    return d ? decodeVault(d) : undefined;
  }

  async fetchReceipt(receipt: string): Promise<ReceiptAccount | undefined> {
    const d = await this.accountData(receipt);
    return d ? decodeReceiptAccount(d) : undefined;
  }

  private ix(accounts: Meta[], data: Uint8Array): Instruction {
    return { programAddress: this.programId, accounts, data } as Instruction;
  }

  /** Builds, signs, sends and polls until confirmed. Returns the signature. */
  async send(feePayer: TransactionSigner, instructions: Instruction[]): Promise<string> {
    const { value: blockhash } = await this.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
    let msg: any = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayerSigner(feePayer, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    );
    for (const i of instructions) msg = appendTransactionMessageInstruction(i, msg);
    const tx = await signTransactionMessageWithSigners(msg);
    return this.sendWire(getBase64EncodedWireTransaction(tx as any), getSignatureFromTransaction(tx as any));
  }

  /**
   * Build a transaction the caller signs now and someone else (the fee payer) signs later.
   * Used for TEE registration: the agent co-signs inside the enclave, the owner signs on their machine.
   */
  async partiallySigned(feePayer: string, instructions: Instruction[]): Promise<string> {
    const { value: blockhash } = await this.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
    let msg: any = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayerSigner(createNoopSigner(address(feePayer)), m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    );
    for (const i of instructions) msg = appendTransactionMessageInstruction(i, msg);
    const tx = await partiallySignTransactionMessageWithSigners(msg);
    return getBase64EncodedWireTransaction(tx as any);
  }

  /** Send a fully signed wire transaction and wait for confirmation. */
  async sendWire(base64: string, signature: string): Promise<string> {
    try {
      await this.rpc.sendTransaction(base64 as any, { encoding: "base64", preflightCommitment: "confirmed" }).send();
    } catch (e: any) {
      // "Simulation failed" alone says nothing: add the runtime's reason and the program's own logs.
      const why: string | undefined = e?.cause?.message;
      const logs: string[] = e?.context?.logs ?? e?.cause?.context?.logs ?? [];
      if (!why && !logs.length) throw e;
      throw new Error(`${e.message}${why ? `: ${why}` : ""}${logs.length ? `\n    ${logs.slice(-8).join("\n    ")}` : ""}`, { cause: e });
    }
    for (let i = 0; i < 60; i++) {
      const { value } = await this.rpc.getSignatureStatuses([signature as Signature]).send();
      const st = value[0];
      if (st?.err) throw new Error(`transaction ${signature} failed: ${JSON.stringify(st.err, (_, v) => (typeof v === "bigint" ? v.toString() : v))}`);
      if (st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized") return signature;
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error(`transaction ${signature} not confirmed in 60s`);
  }

  // ---- instruction builders ----

  async createVault(owner: TransactionSigner, vaultId: bigint, policy: Policy) {
    const vault = await this.vaultPda(owner.address, vaultId);
    return { vault, ix: this.ix([wsig(owner), w(vault), ro(SYSTEM_PROGRAM)], ixData.createVault(vaultId, policy)) };
  }

  setPolicy(owner: TransactionSigner, vault: string, policy: Policy) {
    return this.ix([sig(owner), w(address(vault))], ixData.setPolicy(policy));
  }

  setPaused(owner: TransactionSigner, vault: string, paused: boolean) {
    return this.ix([sig(owner), w(address(vault))], ixData.setPaused(paused));
  }

  fundPaper(owner: TransactionSigner, vault: string, mint: string, amount: bigint) {
    return this.ix([sig(owner), w(address(vault))], ixData.fundPaper(mint, amount));
  }

  registerAgentDev(owner: TransactionSigner, vault: string, agent: TransactionSigner) {
    return this.ix([sig(owner), w(address(vault)), sig(agent)], ixData.registerAgentDev());
  }

  registerAgentQuote(
    owner: TransactionSigner,
    vault: string,
    agent: TransactionSigner,
    a: { teeType: number; measurement: Uint8Array; quoteHash: Uint8Array; expiresAt: bigint },
  ) {
    return this.ix(
      [sig(owner), w(address(vault)), sig(agent)],
      ixData.registerAgentQuote(a.teeType, a.measurement, a.quoteHash, a.expiresAt),
    );
  }

  async submitReceipt(agent: TransactionSigner, vault: string, nonce: bigint, payload: Uint8Array) {
    const receipt = await this.receiptPda(vault, nonce);
    return {
      receipt,
      ix: this.ix([wsig(agent), w(address(vault)), w(receipt), ro(SYSTEM_PROGRAM)], ixData.submitReceipt(nonce, payload)),
    };
  }
}

import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createNoopSigner,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  isSignerRole,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import {
  AGENC_COORDINATION_PROGRAM_ADDRESS,
  COMPUTE_BUDGET_PROGRAM_ADDRESS,
  fetchMaybeAgentRegistration,
  fetchMaybeHireRecord,
  fetchMaybeServiceListing,
  fetchMaybeTask,
  fetchMaybeTaskSubmission,
  fetchMaybeTaskValidationConfig,
  fetchProtocolConfig,
  findClaimPda,
  findHireRecordPda,
  findProtocolConfigPda,
  findTaskSubmissionPda,
  findTaskValidationConfigPda,
  getSetComputeUnitLimitInstruction,
} from "@tetsuo-ai/marketplace-sdk";
import type { Config } from "../config.js";

export type Rpc = ReturnType<typeof createSolanaRpc>;

/** Programs a transaction we hand to a user's wallet may touch. Anything else is refused. */
const ALLOWED_PROGRAMS = new Set<string>([
  AGENC_COORDINATION_PROGRAM_ADDRESS,
  COMPUTE_BUDGET_PROGRAM_ADDRESS,
]);

export const COMPUTE_UNIT_LIMIT = 400_000;

export function createChain(config: Config) {
  const rpc = createSolanaRpc(config.rpcUrl);

  async function protocol() {
    const [pda] = await findProtocolConfigPda();
    const account = await fetchProtocolConfig(rpc, pda);
    return account.data;
  }

  /** Refuse to build anything if AgenC's program surface is not the one this code was written against. */
  async function assertSurface() {
    const p = await protocol();
    if (p.surfaceRevision !== config.requiredSurfaceRevision) {
      throw new Error(
        `AgenC surface revision is ${p.surfaceRevision}, expected ${config.requiredSurfaceRevision}. Upgrade the SDK pins before building transactions.`,
      );
    }
    return p;
  }

  async function listing(pda: string) {
    const acc = await fetchMaybeServiceListing(rpc, address(pda));
    return acc.exists ? acc.data : null;
  }

  async function agent(pda: Address) {
    const acc = await fetchMaybeAgentRegistration(rpc, pda);
    return acc.exists ? acc.data : null;
  }

  async function task(pda: string) {
    const acc = await fetchMaybeTask(rpc, address(pda));
    return acc.exists ? acc.data : null;
  }

  async function hireRecord(taskPda: string) {
    const [pda] = await findHireRecordPda({ task: address(taskPda) });
    const acc = await fetchMaybeHireRecord(rpc, pda);
    return acc.exists ? acc.data : null;
  }

  async function reviewWindowSecs(taskPda: string) {
    const [pda] = await findTaskValidationConfigPda({ task: address(taskPda) });
    const acc = await fetchMaybeTaskValidationConfig(rpc, pda);
    return acc.exists ? acc.data.reviewWindowSecs : null;
  }

  /**
   * Everything settlement instructions need for a humanless hire. The hire
   * record names the designated provider agent, which is the worker.
   */
  async function settlementContext(taskPda: string) {
    const record = await hireRecord(taskPda);
    if (!record) throw new Error("No hire record for task");
    const worker = record.designatedProvider;
    const [claim] = await findClaimPda({ task: address(taskPda), bidder: worker });
    const [submissionPda] = await findTaskSubmissionPda({ claim });
    const submission = await fetchMaybeTaskSubmission(rpc, submissionPda);
    const workerAgent = await agent(worker);
    if (!workerAgent) throw new Error("Worker agent registration not found");
    const p = await protocol();
    return {
      record,
      worker,
      workerAuthority: workerAgent.authority,
      claim,
      submission: submission.exists ? submission.data : null,
      treasury: p.treasury,
    };
  }

  /**
   * Build an UNSIGNED v0 transaction for a user's wallet (Solana Pay
   * transaction request). The wallet is the fee payer and only signer.
   * Refuses any program outside the allowlist and any second signer, then
   * simulates; a failing transaction is never returned.
   */
  async function buildForWallet(wallet: string, instructions: Instruction[]) {
    const payer = address(wallet);
    const all = [getSetComputeUnitLimitInstruction(COMPUTE_UNIT_LIMIT), ...instructions];
    for (const ix of all) {
      if (!ALLOWED_PROGRAMS.has(ix.programAddress)) {
        throw new Error(`Refusing to build: unexpected program ${ix.programAddress}`);
      }
      for (const meta of ix.accounts ?? []) {
        if (isSignerRole(meta.role) && meta.address !== payer) {
          throw new Error(`Refusing to build: extra signer ${meta.address}`);
        }
      }
    }
    const { value: blockhash } = await rpc.getLatestBlockhash().send();
    const message = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayer(payer, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
      (m) => appendTransactionMessageInstructions(all, m),
    );
    const tx = compileTransaction(message);
    const base64 = getBase64EncodedWireTransaction(tx);
    const sim = await rpc
      .simulateTransaction(base64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true })
      .send();
    if (sim.value.err) {
      const logs = (sim.value.logs ?? []).slice(-6).join(" | ");
      throw new Error(`Simulation failed: ${JSON.stringify(sim.value.err, bigintSafe)} ${logs}`);
    }
    return base64;
  }

  /** Sign with a server-held keypair (keeper only) and send. */
  async function sendWithSigner(signer: TransactionSigner, instructions: Instruction[]) {
    const { value: blockhash } = await rpc.getLatestBlockhash().send();
    const message = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayerSigner(signer, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
      (m) => appendTransactionMessageInstructions([getSetComputeUnitLimitInstruction(COMPUTE_UNIT_LIMIT), ...instructions], m),
    );
    const signed = await signTransactionMessageWithSigners(message);
    const signature = getSignatureFromTransaction(signed);
    await rpc.sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: "base64" }).send();
    for (let i = 0; i < 30; i++) {
      const { value } = await rpc.getSignatureStatuses([signature]).send();
      const s = value[0];
      if (s?.err) throw new Error(`Transaction failed: ${JSON.stringify(s.err, bigintSafe)}`);
      if (s?.confirmationStatus === "confirmed" || s?.confirmationStatus === "finalized") return signature;
      await new Promise((r) => setTimeout(r, 2000));
    }
    throw new Error(`Transaction not confirmed in time: ${signature}`);
  }

  return {
    rpc,
    protocol,
    assertSurface,
    listing,
    agent,
    task,
    hireRecord,
    reviewWindowSecs,
    settlementContext,
    buildForWallet,
    sendWithSigner,
    noopSigner: (wallet: string) => createNoopSigner(address(wallet)),
  };
}

export type Chain = ReturnType<typeof createChain>;

export function bigintSafe(_k: string, v: unknown) {
  return typeof v === "bigint" ? v.toString() : v;
}

export function decodeFixedString(bytes: ArrayLike<number>): string {
  return new TextDecoder().decode(Uint8Array.from(bytes)).replace(/\0+$/g, "").trim();
}

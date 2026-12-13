// On-chain anchoring of guard decisions.
//
// After a payment decision is recorded in the local audit chain, the same
// decision (agent, destination, amount, verdict, reason code, audit hash) is
// recorded in the ORBIT GUARD Soroban contract on testnet. The agent vault
// signs, satisfying the contract's agent.require_auth(). Anchoring runs in
// the background through a serial queue: it never blocks or reverses a
// payment, and its outcome is itself written to the audit chain.

import { Address, Contract, Keypair, Networks, TransactionBuilder, nativeToScVal, rpc, xdr } from '@stellar/stellar-sdk';
import { TESTNET } from './stellar.js';

export const REASON_CODES = {
  ALLOW: 0,
  KILL_SWITCH: 1,
  NOT_ALLOWLISTED: 2,
  PER_TX_LIMIT: 3,
  DAILY_LIMIT: 4,
  CATEGORY_LIMIT: 5,
  VELOCITY_LIMIT: 6,
  INVALID_AMOUNT: 7,
  INVALID_DESTINATION: 8,
  INVALID_CATEGORY: 9,
  DUPLICATE_NONCE: 10,
  SELF_PAYMENT: 11,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class DecisionAnchor {
  constructor({ contractId, vaultSecret }) {
    this.contractId = contractId || null;
    this.keypair = vaultSecret ? Keypair.fromSecret(vaultSecret) : null;
    this.rpc = new rpc.Server(TESTNET.rpcUrl);
    this.queue = Promise.resolve();
  }

  get enabled() {
    return Boolean(this.contractId && this.keypair);
  }

  /** Queue an anchor job; resolves with {txHash} or throws. Serialised. */
  anchor(entry) {
    const job = this.queue.then(() => this.#record(entry));
    this.queue = job.catch(() => {});
    return job;
  }

  async #record(entry) {
    const contract = new Contract(this.contractId);
    const account = await this.rpc.getAccount(this.keypair.publicKey());
    const reasonCode = entry.decision === 'ALLOW'
      ? REASON_CODES.ALLOW
      : (REASON_CODES[entry.reasons[0]?.code] ?? 99);
    const operation = contract.call(
      'record_decision',
      new Address(this.keypair.publicKey()).toScVal(),
      new Address(entry.destination).toScVal(),
      nativeToScVal(BigInt(entry.amountStroops), { type: 'i128' }),
      nativeToScVal(entry.decision === 'ALLOW'),
      nativeToScVal(reasonCode, { type: 'u32' }),
      xdr.ScVal.scvBytes(Buffer.from(entry.auditHash, 'hex')),
    );
    const tx = new TransactionBuilder(account, {
      fee: '100000',
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(operation)
      .setTimeout(120)
      .build();
    const prepared = await this.rpc.prepareTransaction(tx);
    prepared.sign(this.keypair);
    const sent = await this.rpc.sendTransaction(prepared);
    if (sent.status === 'ERROR') {
      throw new Error(`Anchor rejected: ${JSON.stringify(sent.errorResult ?? sent)}`);
    }
    for (let attempt = 0; attempt < 24; attempt += 1) {
      await sleep(2500);
      const result = await this.rpc.getTransaction(sent.hash).catch(() => null);
      if (!result || result.status === 'NOT_FOUND') continue;
      if (result.status === 'SUCCESS') return { txHash: sent.hash };
      if (result.status === 'FAILED') throw new Error(`Anchor tx ${sent.hash} failed on-chain.`);
    }
    throw new Error(`Anchor tx ${sent.hash} not confirmed within 60s.`);
  }
}

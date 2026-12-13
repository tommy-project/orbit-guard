// Stellar testnet execution layer.
//
// Approved payments are executed as real native XLM payment operations on
// Stellar testnet, signed by the agent vault key and submitted through the
// Soroban RPC endpoint (sendTransaction + getTransaction polling). The vault
// secret lives only in .env.local (gitignored) or the process environment;
// it is never sent to the browser and never logged.
//
// When no vault secret is configured the executor runs in explicit
// SIMULATION mode and every receipt is labelled as such. The dashboard shows
// which mode is active; nothing is ever dressed up as on-chain when it is not.

import { Asset, Horizon, Keypair, Memo, Networks, Operation, TransactionBuilder, rpc } from '@stellar/stellar-sdk';
import { stroopsToXlm } from './money.js';

export const TESTNET = {
  horizonUrl: process.env.STELLAR_HORIZON_URL || 'https://horizon-testnet.stellar.org',
  rpcUrl: process.env.STELLAR_RPC_URL || 'https://soroban-testnet.stellar.org',
  networkPassphrase: Networks.TESTNET,
  explorerTx: (hash) => `https://stellar.expert/explorer/testnet/tx/${hash}`,
  explorerAccount: (address) => `https://stellar.expert/explorer/testnet/account/${address}`,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class TestnetExecutor {
  constructor(secret) {
    this.horizon = new Horizon.Server(TESTNET.horizonUrl);
    this.rpc = new rpc.Server(TESTNET.rpcUrl);
    this.keypair = secret ? Keypair.fromSecret(secret) : null;
  }

  get mode() {
    return this.keypair ? 'testnet' : 'simulation';
  }

  get vaultAddress() {
    return this.keypair?.publicKey() ?? null;
  }

  async balance(address) {
    try {
      const account = await this.horizon.loadAccount(address);
      const native = account.balances.find((b) => b.asset_type === 'native');
      return native ? native.balance : '0';
    } catch {
      return null;
    }
  }

  /**
   * Execute an approved payment. Returns {mode, txHash, explorerUrl}.
   * Memo carries the start of the audit hash so the on-chain transaction and
   * the local audit chain cross-reference each other.
   */
  async pay({ destination, amountStroops, auditHash }) {
    if (!this.keypair) {
      return { mode: 'simulation', txHash: null, explorerUrl: null };
    }
    const account = await this.horizon.loadAccount(this.keypair.publicKey());
    const tx = new TransactionBuilder(account, {
      fee: '1000', // 0.0001 XLM, comfortably above testnet base fee
      networkPassphrase: TESTNET.networkPassphrase,
    })
      .addOperation(Operation.payment({
        destination,
        asset: Asset.native(),
        amount: stroopsToXlm(amountStroops),
      }))
      .addMemo(Memo.text(`og:${(auditHash || '').slice(0, 25)}`))
      .setTimeout(300)
      .build();
    tx.sign(this.keypair);

    const sent = await this.rpc.sendTransaction(tx);
    if (sent.status === 'ERROR') {
      throw new Error(`RPC rejected transaction: ${JSON.stringify(sent.errorResult ?? sent)}`);
    }
    const txHash = sent.hash;
    // Poll until the transaction is included (testnet ledgers close ~5s).
    for (let attempt = 0; attempt < 24; attempt += 1) {
      await sleep(2500);
      const result = await this.rpc.getTransaction(txHash).catch(() => null);
      if (!result || result.status === 'NOT_FOUND') continue;
      if (result.status === 'SUCCESS') {
        return { mode: 'testnet', txHash, explorerUrl: TESTNET.explorerTx(txHash) };
      }
      if (result.status === 'FAILED') {
        throw new Error(`Transaction ${txHash} failed on-chain.`);
      }
    }
    throw new Error(`Transaction ${txHash} not confirmed within 60s. Check the explorer before retrying.`);
  }
}

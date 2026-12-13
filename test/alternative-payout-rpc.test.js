import test from 'node:test';
import assert from 'node:assert/strict';
import {
  verifyBep20Payment,
  verifySolanaPayment,
  verifyTrc20Payment
} from '../src/marketplace/alternative-payments.js';

const originalFetch = globalThis.fetch;
const topic = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const contract = '0x' + '55d398326f99059ff775485246999027b3197955';
const recipient = '0x' + '1'.repeat(40);
const sender = '0x' + '2'.repeat(40);
const topicAddress = value => '0x' + value.slice(2).toLowerCase().padStart(64, '0');
const json = value => new Response(JSON.stringify(value), { status: 200 });

test.afterEach(() => { globalThis.fetch = originalFetch; });

test('BEP20 payout requires BSC mainnet, exact receipt and minimum confirmations', async () => {
  const hash = '0x' + 'a'.repeat(64);
  const calls = [];
  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    calls.push(request.method);
    const results = {
      eth_chainId: '0x38',
      eth_getTransactionReceipt: {
        transactionHash: hash, status: '0x1', blockNumber: '0x10',
        logs: [{
          address: contract,
          topics: [topic, topicAddress(sender), topicAddress(recipient)],
          data: '0x2710'
        }]
      },
      eth_blockNumber: '0x20'
    };
    return json({ jsonrpc: '2.0', id: request.id, result: results[request.method] });
  };
  const result = await verifyBep20Payment(hash, {
    rpcUrl: 'https://bsc.example/rpc', contractAddress: contract,
    recipientAddress: recipient, senderAddress: sender, expectedUnits: '10000',
    minConfirmations: 15
  });
  assert.equal(result.verified, true);
  assert.equal(result.confirmations, 17);
  assert.deepEqual(calls, ['eth_chainId', 'eth_getTransactionReceipt', 'eth_blockNumber']);
});

test('BEP20 payout rejects a wrong chain before inspecting receipts', async () => {
  const hash = '0x' + 'b'.repeat(64);
  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    const result = request.method === 'eth_chainId' ? '0x1'
      : request.method === 'eth_getTransactionReceipt'
        ? { transactionHash: hash, status: '0x1', blockNumber: '0x10', logs: [] }
        : '0x10';
    return json({ jsonrpc: '2.0', id: request.id, result });
  };
  const wrongChain = await verifyBep20Payment(hash, {
    rpcUrl: 'https://rpc.example', contractAddress: contract,
    recipientAddress: recipient, expectedUnits: '10000'
  });
  assert.deepEqual(wrongChain, { verified: false, reason: 'wrong_chain' });
});

test('BEP20 payout remains pending until the configured confirmation threshold is met', async () => {
  const hash = '0x' + 'd'.repeat(64);
  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    const result = request.method === 'eth_chainId' ? '0x38'
      : request.method === 'eth_getTransactionReceipt'
        ? {
            transactionHash: hash, status: '0x1', blockNumber: '0x10',
            logs: [{
              address: contract,
              topics: [topic, topicAddress(sender), topicAddress(recipient)],
              data: '0x2710'
            }]
          }
        : '0x17';
    return json({ jsonrpc: '2.0', id: request.id, result });
  };
  const result = await verifyBep20Payment(hash, {
    rpcUrl: 'https://bsc.example/rpc', contractAddress: contract,
    recipientAddress: recipient, senderAddress: sender, expectedUnits: '10000', minConfirmations: 15
  });
  assert.equal(result.verified, false);
  assert.equal(result.reason, 'confirmations_pending');
  assert.equal(result.confirmations, 8);
});

test('Solana payout requires mainnet genesis, matching signature and exact finalized token deltas', async () => {
  const signature = '1'.repeat(64);
  const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const calls = [];
  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    calls.push(request.method);
    const result = request.method === 'getGenesisHash'
      ? '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
      : {
          slot: 123, blockTime: 456,
          transaction: { signatures: [signature] },
          meta: {
            err: null,
            preTokenBalances: [
              { mint, owner: 'recipient', uiTokenAmount: { amount: '100' } },
              { mint, owner: 'treasury', uiTokenAmount: { amount: '1000' } }
            ],
            postTokenBalances: [
              { mint, owner: 'recipient', uiTokenAmount: { amount: '1100' } },
              { mint, owner: 'treasury', uiTokenAmount: { amount: '0' } }
            ]
          }
        };
    return json({ jsonrpc: '2.0', id: request.id, result });
  };
  const result = await verifySolanaPayment(signature, {
    rpcUrl: 'https://solana.example/rpc', mintAddress: mint,
    recipientOwner: 'recipient', senderOwner: 'treasury', expectedUnits: '1000'
  });
  assert.equal(result.verified, true);
  assert.deepEqual(calls, ['getGenesisHash', 'getTransaction']);
});

test('TRON payout accepts only a matching solidified transfer from the configured treasury', async () => {
  const hash = 'c'.repeat(64);
  const tronContract = '41' + '22'.repeat(20);
  const tronRecipient = '41' + '11'.repeat(20);
  const tronSender = '41' + '33'.repeat(20);
  globalThis.fetch = async () => json({
    id: hash,
    blockNumber: 789,
    receipt: { result: 'SUCCESS' },
    log: [{
      address: tronContract.slice(2),
      topics: [topic, topicAddress('0x' + tronSender.slice(2)), topicAddress('0x' + tronRecipient.slice(2))],
      data: '0x' + '0'.repeat(60) + '2710'
    }]
  });
  const result = await verifyTrc20Payment(hash, {
    apiUrl: 'https://tron.example', contractAddress: tronContract,
    recipientAddress: tronRecipient, senderAddress: tronSender, expectedUnits: '10000'
  });
  assert.equal(result.verified, true);
  assert.equal(result.blockNumber, 789);
});

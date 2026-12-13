import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server=await readFile(new URL('../src/server.js',import.meta.url),'utf8');

test('BEP-20 and Solana Buyer deposits are pinned to official stablecoin contracts and mainnet RPC',()=>{
 assert.match(server,/OFFICIAL_USDT_BEP20_CONTRACT='0x55d398326f99059ff775485246999027b3197955'/);
 assert.match(server,/OFFICIAL_USDC_SOLANA_MINT='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'/);
 assert.match(server,/USDT_BEP20_CONTRACT_ADDRESS\|\|''\)\.toLowerCase\(\)===OFFICIAL_USDT_BEP20_CONTRACT/);
 assert.match(server,/USDC_SOLANA_MINT_ADDRESS===OFFICIAL_USDC_SOLANA_MINT/);
 assert.match(server,/USDT_BEP20_RPC_URL\|\|''\)\)/);
 assert.match(server,/USDC_SOLANA_RPC_URL\|\|''\)\)/);
 assert.match(server,/USDT_BEP20_DECIMALS\|\|'18'/);
 assert.match(server,/USDC_SOLANA_DECIMALS\|\|'6'/);
});

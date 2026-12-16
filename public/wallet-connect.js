// Browser-wallet helpers for Seller payout onboarding: read the wallet address and sign the
// server-issued ownership challenge without copy/paste. Private keys never leave the wallet.
(function(){
 const B58='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
 function base58(bytes){let n=0n;for(const b of bytes)n=n*256n+BigInt(b);let out='';while(n>0n){out=B58[Number(n%58n)]+out;n/=58n;}let z=0;while(z<bytes.length&&bytes[z]===0)z++;return '1'.repeat(z)+out;}
 function utf8Hex(text){return '0x'+Array.from(new TextEncoder().encode(text),b=>b.toString(16).padStart(2,'0')).join('');}
 function solanaProvider(){const p=window.phantom?.solana||window.solana;return p&&typeof p.signMessage==='function'?p:null;}
 const WALLETS={
  usdt_bep20:{name:'MetaMask (or another EVM wallet)',available:()=>Boolean(window.ethereum?.request),
   async connect(){const accounts=await window.ethereum.request({method:'eth_requestAccounts'});if(!accounts?.[0])throw new Error('No EVM account was shared by the wallet.');return accounts[0];},
   async sign(address,message){return window.ethereum.request({method:'personal_sign',params:[utf8Hex(message),address]});}},
  usdt_trc20:{name:'TronLink',available:()=>Boolean(window.tronLink||window.tronWeb),
   async connect(){if(window.tronLink?.request)await window.tronLink.request({method:'tron_requestAccounts'});const address=window.tronWeb?.defaultAddress?.base58;if(!address)throw new Error('Unlock TronLink and allow this site, then try again.');return address;},
   async sign(_address,message){if(typeof window.tronWeb?.trx?.signMessageV2!=='function')throw new Error('This TronLink version cannot sign messages; update TronLink.');return window.tronWeb.trx.signMessageV2(message);}},
  usdc_solana:{name:'Phantom (or another Solana wallet)',available:()=>Boolean(solanaProvider()),
   async connect(){const p=solanaProvider();const r=await p.connect();const key=(r?.publicKey||p.publicKey);if(!key)throw new Error('No Solana account was shared by the wallet.');return key.toString();},
   async sign(_address,message){const r=await solanaProvider().signMessage(new TextEncoder().encode(message),'utf8');const sig=r?.signature||r;return base58(sig instanceof Uint8Array?sig:new Uint8Array(sig));}}
 };
 const APPS={usdt_bep20:'MetaMask',usdt_trc20:'TronLink',usdc_solana:'Phantom'};
 const PATTERNS={usdt_bep20:/^0x[0-9a-fA-F]{40}$/,usdt_trc20:/^T[1-9A-HJ-NP-Za-km-z]{33}$/,usdc_solana:/^[1-9A-HJ-NP-Za-km-z]{32,44}$/};
 // Opens a page inside the wallet app's own browser, where the wallet can connect and sign.
 function openInAppUrl(provider,url){
  if(provider==='usdt_bep20')return 'https://metamask.app.link/dapp/'+url.replace(/^https?:\/\//,'');
  if(provider==='usdc_solana')return 'https://phantom.app/ul/browse/'+encodeURIComponent(url)+'?ref='+encodeURIComponent(new URL(url).origin);
  if(provider==='usdt_trc20')return 'tronlinkoutside://pull.activity?param='+encodeURIComponent(JSON.stringify({url,action:'open',protocol:'tronlink',version:'1.0'}));
  return '';
 }
 window.IOMWallet={
  appName:provider=>APPS[provider]||'',
  validAddress:(provider,address)=>Boolean(PATTERNS[provider]?.test(String(address||'').trim())),
  openInAppUrl,
  supports:provider=>Object.hasOwn(WALLETS,provider),
  walletName:provider=>WALLETS[provider]?.name||'',
  available:provider=>Boolean(WALLETS[provider]?.available()),
  connect:provider=>WALLETS[provider].connect(),
  sign:(provider,address,message)=>WALLETS[provider].sign(address,message),
  _base58:base58
 };
})();

const u='https://www.zfsnnb.dpdns.org/ai/hub.js?v=20261129f';
try{const r=await fetch(u,{signal:AbortSignal.timeout(60000)});const b=await r.text();console.log(r.status,b.length,b.includes('proxyBase'),b.includes('/api/ai/gw'));}catch(e){console.log('FAIL',e.message)}

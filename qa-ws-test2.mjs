import WS from "ws";
async function tryOne(label, url, opts){
  const t0=Date.now();
  await new Promise((done)=>{
    const ws=new WS(url, opts);
    let doneOnce=false; const fin=()=>{ if(!doneOnce){doneOnce=true; done();} };
    ws.on("open",()=>console.log(label,"open",((Date.now()-t0)/1000).toFixed(2)));
    ws.on("message",(d)=>{const m=JSON.parse(d);console.log(label,"msg",m.t,m.records?m.records.length:"");ws.close();fin();});
    ws.on("error",(e)=>{console.log(label,"err",e.message);fin();});
    setTimeout(()=>{try{ws.terminate();}catch(_){}fin();},12000);
  });
  await new Promise(r=>setTimeout(r,400));
}
await tryOne("workers.dev", "wss://zfsn.zfsn114514.workers.dev/api/board/ws", {});
await tryOne("custom-nodeflate", "wss://www.zfsnnb.dpdns.org/api/board/ws", {perMessageDeflate:false});
await tryOne("custom-uuid", "wss://www.zfsnnb.dpdns.org/api/board/ws", {headers:{Origin:"https://www.zfsnnb.dpdns.org"}});
process.exit(0);

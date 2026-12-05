import WS from "ws";
const t0=Date.now();
for (let i=0;i<4;i++){
  await new Promise((done)=>{
    const ws=new WS("wss://www.zfsnnb.dpdns.org/api/board/ws");
    ws.on("open",()=>console.log(i,"open",((Date.now()-t0)/1000).toFixed(2)));
    ws.on("message",(d)=>{const m=JSON.parse(d);console.log(i,"msg",m.t,m.records?m.records.length:"");ws.close();done();});
    ws.on("error",(e)=>{console.log(i,"err",e.message);done();});
    setTimeout(()=>{ws.terminate();done();},15000);
  });
  await new Promise(r=>setTimeout(r,500));
}
process.exit(0);

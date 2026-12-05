// Keeps Fizzdoc working with the internet off. The build writes this file to /sw.js with ASSETS filled in.
// - Pages: from the network when online, so they are always fresh; from the cache when offline.
// - theme.js and the hashed files under /assets/ (the code of every tool): kept on the device when this worker installs.
// - The speech and background model and runtime files (.onnx, .wasm) are never stored here; their tools keep
//   them in their own caches. Their small files (model lists, runtime loaders) are kept like any other file.
const ASSETS = ["/fizzdoc/theme.js","/fizzdoc/assets/abnfDiagram-S7VZAUFO-Bz6SVzsY.js","/fizzdoc/assets/arc-u4EpL7DR.js","/fizzdoc/assets/architecture-WOLXFQ4H-N4hjDI17.js","/fizzdoc/assets/architectureDiagram-YGSQEFNW-BmgXO-3U.js","/fizzdoc/assets/audio-BVLgKjdf.js","/fizzdoc/assets/audio-split-Ce4rjgHR.css","/fizzdoc/assets/audio-split-rrM8xBmd.js","/fizzdoc/assets/background-DAzUpKye.js","/fizzdoc/assets/background-worker-BE-XcjT0.js","/fizzdoc/assets/baloo-2-devanagari-wght-normal-B4j4n2PV.woff2","/fizzdoc/assets/baloo-2-latin-ext-wght-normal-Dz43yst_.woff2","/fizzdoc/assets/baloo-2-latin-wght-normal-B_TVFhwJ.woff2","/fizzdoc/assets/baloo-2-vietnamese-wght-normal-C4ZonJY6.woff2","/fizzdoc/assets/bangers-latin-400-normal-BAEm-Pv0.woff","/fizzdoc/assets/bangers-latin-400-normal-DeHY8Ncq.woff2","/fizzdoc/assets/bangers-latin-ext-400-normal-7BLmjjiv.woff2","/fizzdoc/assets/bangers-latin-ext-400-normal-CzVt_Cgx.woff","/fizzdoc/assets/bangers-vietnamese-400-normal-BbvBhFjQ.woff2","/fizzdoc/assets/bangers-vietnamese-400-normal-Ll9rymNv.woff","/fizzdoc/assets/blockDiagram-APKKGZFW-BlyKnD3n.js","/fizzdoc/assets/bpmnIcons-APHXDYXF-C0jbCElo.js","/fizzdoc/assets/browser-B3jJaLa3.js","/fizzdoc/assets/c4Diagram-KJ2TOQU5-CClsYg1k.js","/fizzdoc/assets/chunk-2Q5K7J3B-BTf1aM4y.js","/fizzdoc/assets/chunk-5VM5RSS4-CICgGXoS.js","/fizzdoc/assets/chunk-HFQBQIA3-D4AjiXeR.js","/fizzdoc/assets/chunk-JWPE2WC7-D2C5Jqia.js","/fizzdoc/assets/chunk-KQLB2F66-CL3-CDI9.js","/fizzdoc/assets/chunk-KS47KZWR-B3zOGDkX.js","/fizzdoc/assets/chunk-OY52VR5R-Dyc7dqeL.js","/fizzdoc/assets/chunk-QB3YPZ4I-DBE5wDrx.js","/fizzdoc/assets/chunk-TU62E6Q5-BkeYDTMO.js","/fizzdoc/assets/chunk-XXDRQBXY-CWjRdtbu.js","/fizzdoc/assets/classDiagram-v2-L25IHNXF-vApwnztR.js","/fizzdoc/assets/collage-CRW2qAQh.js","/fizzdoc/assets/compress-DbG01TGW.js","/fizzdoc/assets/conversion-BdZyqIKS.js","/fizzdoc/assets/convert-hplrLbUP.js","/fizzdoc/assets/cose-bilkent-JH36ORCC-jHOjVKZ8.js","/fizzdoc/assets/cynefin-EF2NZ3EQ-ByOEYLrr.js","/fizzdoc/assets/cynefinDiagram-L36ESFBY-DhotbJLD.js","/fizzdoc/assets/cytoscape.esm-D8hmNT7k.js","/fizzdoc/assets/dagre-SPEB5RXH-C8y35Snf.js","/fizzdoc/assets/defaultLocale-DeDIAtVl.js","/fizzdoc/assets/diagram-3B7GL73J-ii2sXVZw.js","/fizzdoc/assets/diagram-DNEMPZML-Cz7YUSln.js","/fizzdoc/assets/diagram-L3MUGCDN-CNW5E2ku.js","/fizzdoc/assets/diagram-LA4NIPWU-DunxrAs3.js","/fizzdoc/assets/diagram-MHCOC4E2-CcTvuR20.js","/fizzdoc/assets/diagram-XPFHEONP-DD9-N37L.js","/fizzdoc/assets/doc-scanner-BATby8Dd.js","/fizzdoc/assets/ebnfDiagram-UZSYDL2S-7X10JQaz.js","/fizzdoc/assets/edit-pdf-fGiS4oHz.js","/fizzdoc/assets/edit-pdf-jDDOCVWw.css","/fizzdoc/assets/editor-ui-CHjwdn6A.js","/fizzdoc/assets/elk-XV6XMXQE-Bz1Gn6cq.js","/fizzdoc/assets/erDiagram-EYBAPDEH-BMZmPO0v.js","/fizzdoc/assets/es-DZKrjFqV.js","/fizzdoc/assets/eventmodeling-K75KTNOO-Dd6cWXbW.js","/fizzdoc/assets/excel-to-pdf--9mB7_mt.js","/fizzdoc/assets/exif-redact-CLBPfHPV.js","/fizzdoc/assets/flowDiagram-MALGAFMO-D8nViVsD.js","/fizzdoc/assets/ganttDiagram-23REXITY-D92bmo9S.js","/fizzdoc/assets/gitGraph-VSP46ZUC-DfJw6sEx.js","/fizzdoc/assets/gitGraphDiagram-STJD7YCW-CXYxDfbf.js","/fizzdoc/assets/graphlib-7nQ5Ng6P.js","/fizzdoc/assets/id-photo-BESGQPyA.js","/fizzdoc/assets/index-C3XRwkBX.js","/fizzdoc/assets/index-CDDmEJDF.css","/fizzdoc/assets/info-OHQRW6UA-CjLCLrU-.js","/fizzdoc/assets/infoDiagram-KBXO4MBG-nCVIOXxZ.js","/fizzdoc/assets/init-C-OQMol4.js","/fizzdoc/assets/inter-cyrillic-ext-wght-normal-BOeWTOD4.woff2","/fizzdoc/assets/inter-cyrillic-wght-normal-DqGufNeO.woff2","/fizzdoc/assets/inter-greek-ext-wght-normal-DlzME5K_.woff2","/fizzdoc/assets/inter-greek-wght-normal-CkhJZR-_.woff2","/fizzdoc/assets/inter-latin-ext-wght-normal-DO1Apj_S.woff2","/fizzdoc/assets/inter-latin-wght-normal-Dx4kXJAl.woff2","/fizzdoc/assets/inter-vietnamese-wght-normal-CBcvBZtf.woff2","/fizzdoc/assets/ishikawaDiagram-M35NCXHK-CVK_p-vR.js","/fizzdoc/assets/journeyDiagram-OPLOXDXO-BW7pVZch.js","/fizzdoc/assets/kalam-devanagari-700-normal-B52CSkpd.woff","/fizzdoc/assets/kalam-devanagari-700-normal-BeU_-hjz.woff2","/fizzdoc/assets/kalam-latin-700-normal-7TSuSrjP.woff","/fizzdoc/assets/kalam-latin-700-normal-D2H-9ISU.woff2","/fizzdoc/assets/kalam-latin-ext-700-normal-BA-KJHgr.woff","/fizzdoc/assets/kalam-latin-ext-700-normal-CwgfRD_T.woff2","/fizzdoc/assets/kanban-definition-BZKZHSQY-BpEAKt0e.js","/fizzdoc/assets/katex-CePi8B18.js","/fizzdoc/assets/linear-BUW-hfKZ.js","/fizzdoc/assets/local-DNRuZFhx.js","/fizzdoc/assets/marked.esm-DhbSpI8L.js","/fizzdoc/assets/mermaid-BltzSA3g.js","/fizzdoc/assets/mermaid-parser.core-COIcZcUy.js","/fizzdoc/assets/mindmap-definition-I2QAS2VK-BLDaZ7Ns.js","/fizzdoc/assets/notepad-CzTp7EzZ.css","/fizzdoc/assets/notepad-HCmNmoN5.js","/fizzdoc/assets/ocr--rG3vZHy.js","/fizzdoc/assets/ocr-viewer-BcZB9D7m.js","/fizzdoc/assets/ocr-viewer-rF_Xfrrp.css","/fizzdoc/assets/office-BDyLsRv4.js","/fizzdoc/assets/office-markdown-D3HUvJHE.js","/fizzdoc/assets/ordinal-BDEzSJ7C.js","/fizzdoc/assets/ort.wasm.bundle.min-C_65svCS.js","/fizzdoc/assets/ort.webgpu.min-C0hrg1L0.js","/fizzdoc/assets/packet-JDAUHWVQ-BLZBtLfk.js","/fizzdoc/assets/pdf-BtDmaPWW.js","/fizzdoc/assets/pdf-text-B8YfYFG4.js","/fizzdoc/assets/pdf.worker.min-B5Yc7dP4.mjs","/fizzdoc/assets/pdf.worker.min-DWUwFEUm.js","/fizzdoc/assets/pegDiagram-FD4XPPHP-BGXkVRzW.js","/fizzdoc/assets/photo-DKjEscXT.js","/fizzdoc/assets/photo-edit-CEOwwu4F.css","/fizzdoc/assets/photo-edit-Hb_PGYa_.js","/fizzdoc/assets/pie-XZMESJXO-B6_gmpOf.js","/fizzdoc/assets/pieDiagram-J4AKIIQI-D9icihIO.js","/fizzdoc/assets/qpdf-B7vamGNu.wasm","/fizzdoc/assets/qr-Bdtfe4lN.css","/fizzdoc/assets/qr-Dx0gUOBf.js","/fizzdoc/assets/qr-scan-CZHnGEuB.css","/fizzdoc/assets/qr-scan-YcqqIHUw.js","/fizzdoc/assets/quadrantDiagram-XTYBLID2-D_jGf_rR.js","/fizzdoc/assets/radar-ABXABTNO-Cn73yeWJ.js","/fizzdoc/assets/railroad-I3PHUGI6-BpyMILS7.js","/fizzdoc/assets/railroad-abnf-LNEFI6M7-BNNo6wqJ.js","/fizzdoc/assets/railroad-ebnf-DWYD2UWJ-ClyQv68Q.js","/fizzdoc/assets/railroad-peg-JR7BVNR7-DqONFNoj.js","/fizzdoc/assets/railroadDiagram-MRQ6NCDL-IY30WWgD.js","/fizzdoc/assets/raster-Dz5FSA8H.js","/fizzdoc/assets/redact-pdf-CnwG7-Yx.css","/fizzdoc/assets/redact-pdf-zYjaKKI0.js","/fizzdoc/assets/remove-bg-BTJleRnr.js","/fizzdoc/assets/remove-bg-Boi8eIL1.css","/fizzdoc/assets/requirementDiagram-Y7LWUY3S-D-ZFSV_-.js","/fizzdoc/assets/rolldown-runtime-DUjHZjTj.js","/fizzdoc/assets/rolldown-runtime-I1t7kcUN.js","/fizzdoc/assets/sankeyDiagram-WGJFYUXA-DxSbr-2i.js","/fizzdoc/assets/scan-Ddy0VjEC.js","/fizzdoc/assets/sequenceDiagram-5NDRBG5M-BFjsts5U.js","/fizzdoc/assets/sizeCapture-INFHLROL-DmAwz3Ag.js","/fizzdoc/assets/src-CohbRWDK.js","/fizzdoc/assets/src-_6d32MFs.js","/fizzdoc/assets/stamp-C9bJwG2Z.js","/fizzdoc/assets/stateDiagram-v2-FJ4FJNEA-exC3SS0H.js","/fizzdoc/assets/sticker-text-CayWELLK.js","/fizzdoc/assets/sticker-text-DqVL5Olw.css","/fizzdoc/assets/swimlanes-UMQ2AFYF-cdJv2SAD.js","/fizzdoc/assets/swimlanesDiagram-OMPLPG4O-cgUjuQDO.js","/fizzdoc/assets/teko-devanagari-700-normal-C2yCRtvW.woff","/fizzdoc/assets/teko-devanagari-700-normal-CMp-yW5z.woff2","/fizzdoc/assets/teko-latin-700-normal-CyJjSmwf.woff","/fizzdoc/assets/teko-latin-700-normal-D19WDQ7P.woff2","/fizzdoc/assets/teko-latin-ext-700-normal-C-gilgl0.woff2","/fizzdoc/assets/teko-latin-ext-700-normal-D9MAGFYZ.woff","/fizzdoc/assets/timeline-definition-SEUHKTQE-BUF-An7o.js","/fizzdoc/assets/transcribe-DMi8_jBF.js","/fizzdoc/assets/transcribe-worker-BmgjGzH3.js","/fizzdoc/assets/treeView-D4JQ5SDB-lZEAV1Xp.js","/fizzdoc/assets/treemap-SAJKECNS-Cpg6JNDJ.js","/fizzdoc/assets/usecaseDiagram-AFA6YXN4-DrdMPgRY.js","/fizzdoc/assets/vennDiagram-NNMJR3RB-L3GQrOs8.js","/fizzdoc/assets/video-background-SOLA9Kby.js","/fizzdoc/assets/video-fx-DfOlfXMY.js","/fizzdoc/assets/video-merge-ByzPtxRS.js","/fizzdoc/assets/video-merge-CuR6_OEd.js","/fizzdoc/assets/video-quick--UTxkiTO.js","/fizzdoc/assets/video-quick-B4StHoon.js","/fizzdoc/assets/video-timeline-BRTWaI-y.js","/fizzdoc/assets/viewer-Ce9PZB_4.js","/fizzdoc/assets/viewer-DMo1SRyq.css","/fizzdoc/assets/wardley-7MLQ67FV-AeZZ08R_.js","/fizzdoc/assets/wardleyDiagram-S7YFUSEH-8moosmDR.js","/fizzdoc/assets/worker-D5gjHFnn.js","/fizzdoc/assets/xychartDiagram-GGNKY7IX-BpMcadXx.js","/fizzdoc/assets/zxing_reader-DphUacma.wasm"];
// Where the site keeps this copy of Fizzdoc: '/' on fizzdoc.com, '/fizzdoc' when mounted under another site.
const BASE = '/fizzdoc';
// The "needs the internet once" message and the home link, per language: { en: { needed, home, link }, hi: … }.
const OFFLINE = {"en":{"needed":"You’re offline, and this tool isn’t on this device yet. It needs the internet once: connect and try again.","home":"Fizzdoc home","link":"/fizzdoc/"},"zh":{"needed":"你现在离线，这个工具还没存到本机。它需要联网一次：连上网再试。","home":"Fizzdoc 首页","link":"/fizzdoc/zh/"},"hi":{"needed":"आप ऑफ़लाइन हैं, और यह टूल अभी इस डिवाइस पर नहीं है। इसे एक बार इंटरनेट चाहिए: कनेक्ट करें और फिर से कोशिश करें।","home":"Fizzdoc होम","link":"/fizzdoc/hi/"},"bn":{"needed":"আপনি অফলাইনে আছেন, আর এই টুলটি এখনও এই ডিভাইসে নেই। একবার ইন্টারনেট লাগবে: সংযোগ করে আবার চেষ্টা করুন।","home":"Fizzdoc হোম","link":"/fizzdoc/bn/"},"mr":{"needed":"तुम्ही ऑफलाइन आहात, आणि हे टूल अजून या डिव्हाइसवर नाही. त्याला एकदा इंटरनेट लागते: कनेक्ट करा आणि पुन्हा प्रयत्न करा.","home":"Fizzdoc होम","link":"/fizzdoc/mr/"},"ta":{"needed":"நீங்கள் ஆஃப்லைனில் உள்ளீர்கள், இந்தக் கருவி இன்னும் இந்தச் சாதனத்தில் இல்லை. இதற்கு ஒருமுறை இணையம் தேவை: இணைத்து மீண்டும் முயலவும்.","home":"Fizzdoc முகப்பு","link":"/fizzdoc/ta/"},"te":{"needed":"మీరు ఆఫ్‌లైన్‌లో ఉన్నారు, ఈ టూల్ ఇంకా ఈ పరికరంలో లేదు. దీనికి ఒకసారి ఇంటర్నెట్ కావాలి: కనెక్ట్ చేసి మళ్లీ ప్రయత్నించండి.","home":"Fizzdoc హోమ్","link":"/fizzdoc/te/"},"es":{"needed":"Estás sin conexión y esta herramienta aún no está en este dispositivo. Necesita internet una vez: conéctate y vuelve a intentarlo.","home":"Inicio de Fizzdoc","link":"/fizzdoc/es/"},"pt":{"needed":"Você está offline e esta ferramenta ainda não está neste dispositivo. Ela precisa da internet uma vez: conecte-se e tente de novo.","home":"Página inicial do Fizzdoc","link":"/fizzdoc/pt/"},"fr":{"needed":"Vous êtes hors ligne et cet outil n’est pas encore sur cet appareil. Il a besoin d’internet une fois : connectez-vous et réessayez.","home":"Accueil Fizzdoc","link":"/fizzdoc/fr/"},"de":{"needed":"Du bist offline, und dieses Werkzeug ist noch nicht auf diesem Gerät. Es braucht einmal Internet: Verbinde dich und versuche es erneut.","home":"Fizzdoc Startseite","link":"/fizzdoc/de/"},"it":{"needed":"Sei offline e questo strumento non è ancora su questo dispositivo. Serve internet una volta: connettiti e riprova.","home":"Home di Fizzdoc","link":"/fizzdoc/it/"},"nl":{"needed":"Je bent offline en deze tool staat nog niet op dit apparaat. Hij heeft één keer internet nodig: maak verbinding en probeer het opnieuw.","home":"Fizzdoc home","link":"/fizzdoc/nl/"},"pl":{"needed":"Jesteś offline, a tego narzędzia nie ma jeszcze na tym urządzeniu. Potrzebuje internetu jeden raz: połącz się i spróbuj ponownie.","home":"Strona główna Fizzdoc","link":"/fizzdoc/pl/"},"tr":{"needed":"Çevrimdışısınız ve bu araç henüz bu cihazda değil. Bir kez internet gerekiyor: bağlanın ve yeniden deneyin.","home":"Fizzdoc ana sayfa","link":"/fizzdoc/tr/"},"id":{"needed":"Kamu sedang offline, dan alat ini belum ada di perangkat ini. Alat ini butuh internet sekali: sambungkan lalu coba lagi.","home":"Beranda Fizzdoc","link":"/fizzdoc/id/"},"vi":{"needed":"Bạn đang ngoại tuyến và công cụ này chưa có trên thiết bị. Công cụ cần internet một lần: hãy kết nối rồi thử lại.","home":"Trang chủ Fizzdoc","link":"/fizzdoc/vi/"},"ja":{"needed":"オフラインです。このツールはまだこの端末に保存されていません。一度だけインターネットが必要です。接続してからもう一度お試しください。","home":"Fizzdocホーム","link":"/fizzdoc/ja/"}};
const SHELL = 'fizzdoc-shell';
const PAGES = 'fizzdoc-pages';
// Responses vary only by Accept-Encoding/Origin, which don't change what a file contains.
const ANY = { ignoreVary: true };

// Hashed names never change content, so files kept by an earlier version are reused, not downloaded again.
// Old files are not deleted: pages cached by an earlier version still need them.
// The home page is the installed app's start page, so it is kept too (fresh with each version).
self.addEventListener('install', (event) => {
  event.waitUntil(
    Promise.all([
      caches.open(SHELL).then((cache) => Promise.all(ASSETS.map(async (url) => (await cache.match(url, ANY)) || cache.add(url)))),
      caches.open(PAGES).then((cache) => cache.add(`${BASE}/`)),
    ]),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      await self.registration.navigationPreload?.enable();
      // Take charge of the open page now, so its first run can already say the tool works offline.
      await self.clients.claim();
      // The page that installed this worker loaded before it existed, so keep that page now.
      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      await Promise.all(clients.map((client) => fetch(client.url).then((response) => keep(PAGES, pageKey(client.url), response), () => {})));
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin || request.headers.has('range')) return;
  if (url.pathname.startsWith(`${BASE}/bg/`) || url.pathname.startsWith(`${BASE}/whisper/`)) {
    if (/\.(onnx|wasm)(\.part\d+)?$/.test(url.pathname)) return;
  }
  if (request.mode === 'navigate') event.respondWith(networkFirst(event, PAGES, pageKey(request.url)));
  else if (url.pathname.startsWith(`${BASE}/assets/`)) event.respondWith(cacheFirst(event));
  else event.respondWith(networkFirst(event, SHELL, request));
});

const pageKey = (href) => href.split(/[?#]/)[0];

function keep(name, key, response) {
  if (!response.ok || response.type !== 'basic' || response.redirected) return;
  return caches.open(name).then((cache) => cache.put(key, response));
}

async function networkFirst(event, name, key) {
  try {
    const response = (await event.preloadResponse) || (await fetch(event.request));
    event.waitUntil(Promise.resolve(keep(name, key, response.clone())).catch(() => {}));
    return response;
  } catch (error) {
    const cached = await caches.match(key, ANY);
    if (cached) return cached;
    if (event.request.mode === 'navigate') return offlinePage(new URL(event.request.url));
    throw error;
  }
}

// A page that was never opened: say so plainly, in the page's language, instead of the browser's error page.
function offlinePage(url) {
  const first = url.pathname.split('/')[1];
  const lang = first in OFFLINE ? first : 'en';
  const { needed, home, link } = OFFLINE[lang];
  const html = `<!doctype html><html lang="${lang}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Fizzdoc</title>
<style>body{max-width:32rem;margin:20vh auto;padding:0 24px;font:18px/1.6 system-ui,sans-serif;color:#18181b;background:#fafafa}a{color:#4f46e5}@media (prefers-color-scheme:dark){body{color:#f4f4f5;background:#09090b}a{color:#a5b4fc}}</style>
<p>${needed}</p><p><a href="${link}">${home}</a></p>`;
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

async function cacheFirst(event) {
  const cached = await caches.match(event.request, ANY);
  if (cached) return cached;
  const response = await fetch(event.request);
  event.waitUntil(Promise.resolve(keep(SHELL, event.request, response.clone())).catch(() => {}));
  return response;
}

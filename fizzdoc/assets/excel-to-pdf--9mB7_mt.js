import{i as e}from"./convert-hplrLbUP.js";var t=e=>e.replace(/[&<>"']/g,e=>({"&":`&amp;`,"<":`&lt;`,">":`&gt;`,'"':`&quot;`,"'":`&#39;`})[e]),n=e=>e.replace(/\.[^.]*$/,``)||`Spreadsheet`;async function r(r){let i=(await e(r)).map(({name:e,rows:n})=>`
<section class="sheet">
  <h1>${t(e)}</h1>
  <table><tbody>${n.map(e=>`<tr>${e.map(e=>`<td>${t(e)}</td>`).join(``)}</tr>`).join(`
`)}</tbody></table>
</section>`).join(`
`);return{html:`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${t(n(r.name))}</title>
<style>
  @page { size: A4 landscape; margin: 14mm; }
  * { box-sizing: border-box; }
  body { color: #172033; font: 10pt/1.4 Arial, sans-serif; }
  .sheet + .sheet { break-before: page; page-break-before: always; }
  h1 { font-size: 18pt; margin: 0 0 12pt; overflow-wrap: anywhere; }
  table { border-collapse: collapse; table-layout: auto; width: 100%; }
  td { border: 1px solid #aab2c0; padding: 4pt 6pt; overflow-wrap: anywhere; vertical-align: top; }
  tr { break-inside: avoid; page-break-inside: avoid; }
</style>
</head>
<body>${i}</body>
</html>`,title:n(r.name)}}export{r as xlsxToHtml};
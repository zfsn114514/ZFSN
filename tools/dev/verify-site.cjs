#!/usr/bin/env node
/**
 * ZFSN 站点线上基线验证脚本
 *
 * 用法:
 *   node tools/dev/verify-site.cjs [--base https://www.zfsnnb.dpdns.org] [--json]
 *
 * 零依赖：仅使用 Node 22 原生 fetch，不引入任何 npm 包。
 *
 * 检查项:
 *   1. 首页 200 与关键安全响应头（Content-Type 含 charset、X-Content-Type-Options、
 *      Referrer-Policy、CSP frame-ancestors、Permissions-Policy）
 *   2. sitemap.xml 中每条 URL 返回 200
 *   3. 首页引用的本地 css/js 资源（<link>、<script src>）返回 200
 *   4. SEO 基础项（title 长度、meta description、canonical、og:title、JSON-LD 可解析）
 *   5. 独立子页面状态码
 *   6. 不存在路径 /__not_found_probe__ 的返回码（200 视为 WARN/FAIL，说明 SPA 回退）
 *
 * 汇总 PASS/WARN/FAIL；存在 FAIL 时进程退出码非 0；--json 输出结构化结果。
 */

'use strict';

const DEFAULT_BASE = 'https://www.zfsnnb.dpdns.org';

// path: 展示用路径；url: 显式指定探测地址（独立 Worker / 子域时使用，例如 gamehub）
const SUBPAGES = [
  { path: '/rhythm/' },
  { path: '/resonance/' },
  { path: '/minesweeper/' },
  { path: '/typing/' },
  { path: '/ulb/' },
  { path: '/minecraft/' },
  { path: '/board/' },
  { path: '/ai/' },
  { path: '/admin/' },
  { path: '/records/' },
  { path: '/lyric/' },
  { path: '/fizzdoc/' },
  { path: '/fnf/' },
  { path: '/gamehub/', url: 'https://games.zfsnnb.dpdns.org/' },
  { path: '/voice/' },
  { path: '/pvz/pvz-portable' },
];

const NOT_FOUND_PROBE = '/__not_found_probe__';

// ── 参数解析 ──────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const opts = { base: DEFAULT_BASE, json: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--base') opts.base = argv[++i] || DEFAULT_BASE;
    else if (a.startsWith('--base=')) opts.base = a.slice('--base='.length);
  }
  return opts;
}

function normalizeBase(base) {
  return base.replace(/\/+$/, '');
}

// ── 结果收集 ───────────────────────────────────────────────────────────────
const results = [];

function add(category, id, status, message, details) {
  results.push({ category, id, status, message, ...(details ? { details } : {}) });
}

function levelRank(s) {
  return s === 'FAIL' ? 2 : s === 'WARN' ? 1 : 0;
}

// ── HTTP 工具 ──────────────────────────────────────────────────────────────
async function get(url, { method = 'GET', retries = 1 } = {}) {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method,
      redirect: 'follow',
      headers: { 'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
    });
    const text = await res.text();
    return {
      ok: true,
      status: res.status,
      finalUrl: res.url,
      headers: res.headers,
      text,
      ms: Date.now() - started,
      error: null,
    };
  } catch (e) {
    const error = e && e.message ? e.message : String(e);
    // 网络抖动（ECONNRESET / socket hang up / TLS 瞬时失败）重试一次再判定
    if (retries > 0) {
      await new Promise((r) => setTimeout(r, 400));
      return get(url, { method, retries: retries - 1 });
    }
    return {
      ok: false,
      status: 0,
      finalUrl: url,
      headers: new Headers(),
      text: '',
      ms: Date.now() - started,
      error,
    };
  }
}

// ── HTML 解析（正则，不依赖 DOM 库）─────────────────────────────────────────
function extractLinkHrefs(html) {
  const out = [];
  const re = /<link\b[^>]*>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const tag = m[0];
    const href = /href\s*=\s*["']([^"']+)["']/i.exec(tag);
    const rel = /rel\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (!href) continue;
    const relVal = rel ? rel[1].toLowerCase() : '';
    // 只收样式表与本地资源；图标/预加载/DSN 等不纳入静态资源可达性检查
    if (relVal && !relVal.includes('stylesheet')) continue;
    out.push(href[1]);
  }
  return out;
}

function extractScriptSrcs(html) {
  const out = [];
  const re = /<script\b[^>]*>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const tag = m[0];
    const src = /src\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (src) out.push(src[1]);
  }
  return out;
}

function extractMeta(html, name) {
  const re = new RegExp(
    `<meta\\b[^>]*\\b(?:name|property)\\s*=\\s*["']${name}["'][^>]*>`,
    'i'
  );
  const tag = re.exec(html);
  if (!tag) return null;
  const content = /content\s*=\s*["']([^"']*)["']/i.exec(tag[0]);
  return content ? content[1] : '';
}

function extractTitle(html) {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return m ? m[1].replace(/\s+/g, ' ').trim() : null;
}

function extractCanonical(html) {
  const m = /<link\b[^>]*rel\s*=\s*["']canonical["'][^>]*>/i.exec(html) ||
    /<link\b[^>]*href\s*=\s*["'][^"']*["'][^>]*rel\s*=\s*["']canonical["'][^>]*>/i.exec(html);
  if (!m) return null;
  const href = /href\s*=\s*["']([^"']+)["']/i.exec(m[0]);
  return href ? href[1] : '';
}

function extractJsonLdBlocks(html) {
  const blocks = [];
  const re = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html)) !== null) blocks.push(m[1].trim());
  return blocks;
}

function isLocalRef(href) {
  if (!href) return false;
  if (href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:')) return false;
  if (/^https?:\/\//i.test(href)) return false;
  return true;
}

function resolveUrl(base, ref) {
  if (ref.startsWith('/')) return normalizeBase(base) + ref;
  return normalizeBase(base) + '/' + ref.replace(/^(?=\.)/, '').replace(/^\//, '');
}

// ── 各检查阶段 ──────────────────────────────────────────────────────────────
async function checkHomepage(base) {
  const res = await get(base + '/');

  if (!res.ok) {
    add('homepage', 'home-status', 'FAIL', `首页请求失败: ${res.error}`);
    return null;
  }
  if (res.status === 200) {
    add('homepage', 'home-status', 'PASS', `首页返回 200（${res.ms} ms）`);
  } else if (res.status >= 300 && res.status < 400) {
    add('homepage', 'home-status', 'WARN', `首页返回 ${res.status} 跳转，最终地址 ${res.finalUrl}`);
  } else {
    add('homepage', 'home-status', 'FAIL', `首页返回非 200 状态码: ${res.status}`);
  }

  const ct = res.headers.get('content-type') || '';
  if (/charset=/i.test(ct) && /utf-?8/i.test(ct)) {
    add('headers', 'content-type', 'PASS', `Content-Type 含 charset: ${ct}`);
  } else {
    add('headers', 'content-type', 'FAIL', `Content-Type 缺少 charset=utf-8，实际: "${ct}"`);
  }

  const xcto = res.headers.get('x-content-type-options');
  if (xcto && /nosniff/i.test(xcto)) {
    add('headers', 'x-content-type-options', 'PASS', `X-Content-Type-Options: ${xcto}`);
  } else {
    add('headers', 'x-content-type-options', 'FAIL', `缺少 X-Content-Type-Options: nosniff，实际: "${xcto}"`);
  }

  const rp = res.headers.get('referrer-policy');
  if (rp && rp.trim()) {
    add('headers', 'referrer-policy', 'PASS', `Referrer-Policy: ${rp}`);
  } else {
    add('headers', 'referrer-policy', 'FAIL', '缺少 Referrer-Policy 响应头');
  }

  const csp = res.headers.get('content-security-policy');
  if (csp && /frame-ancestors/i.test(csp)) {
    add('headers', 'csp-frame-ancestors', 'PASS', `CSP 含 frame-ancestors: ${csp}`);
  } else {
    add('headers', 'csp-frame-ancestors', 'FAIL', `CSP 缺少 frame-ancestors 指令，实际: "${csp}"`);
  }

  const pp = res.headers.get('permissions-policy');
  if (pp && pp.trim()) {
    add('headers', 'permissions-policy', 'PASS', `Permissions-Policy: ${pp}`);
  } else {
    add('headers', 'permissions-policy', 'FAIL', '缺少 Permissions-Policy 响应头');
  }

  return res;
}

async function checkSitemap(base) {
  const res = await get(base + '/sitemap.xml');
  if (!res.ok) {
    add('sitemap', 'sitemap-fetch', 'FAIL', `sitemap.xml 请求失败: ${res.error}`);
    return;
  }
  if (res.status !== 200) {
    add('sitemap', 'sitemap-fetch', 'FAIL', `sitemap.xml 返回 ${res.status}`);
    return;
  }
  const locs = [...res.text.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim());
  if (!locs.length) {
    add('sitemap', 'sitemap-locs', 'WARN', 'sitemap.xml 中未解析到 <loc> URL');
    return;
  }
  add('sitemap', 'sitemap-locs', 'PASS', `sitemap.xml 共 ${locs.length} 条 URL`);

  for (const loc of locs) {
    const r = await get(loc);
    if (!r.ok) {
      add('sitemap', 'sitemap-url:' + loc, 'FAIL', `URL 请求失败: ${loc}（${r.error}）`);
    } else if (r.status === 200) {
      add('sitemap', 'sitemap-url:' + loc, 'PASS', `200 ${loc}`);
    } else {
      add('sitemap', 'sitemap-url:' + loc, 'FAIL', `${r.status} ${loc}`);
    }
  }
}

async function checkHomeAssets(base, homeRes) {
  if (!homeRes) return;
  const refs = [...extractLinkHrefs(homeRes.text), ...extractScriptSrcs(homeRes.text)]
    .filter(isLocalRef);
  const unique = [...new Set(refs)];
  if (!unique.length) {
    add('assets', 'home-assets', 'WARN', '首页未解析到本地 css/js 引用');
    return;
  }

  let pass = 0;
  const failures = [];
  for (const ref of unique) {
    const url = resolveUrl(base, ref);
    const r = await get(url);
    if (!r.ok) {
      failures.push(`${ref}（请求失败: ${r.error}）`);
    } else if (r.status === 200) {
      pass++;
    } else {
      failures.push(`${ref}（HTTP ${r.status}）`);
    }
  }
  if (failures.length === 0) {
    add('assets', 'home-assets', 'PASS', `首页 ${pass} 个本地 css/js 资源全部 200`);
  } else {
    add(
      'assets',
      'home-assets',
      failures.some((f) => f.includes('HTTP 5') || f.includes('请求失败')) ? 'FAIL' : 'WARN',
      `首页本地资源 ${pass} 个 200，${failures.length} 个异常`,
      failures
    );
  }
}

function checkSeo(homeRes) {
  if (!homeRes) return;
  const html = homeRes.text;

  const title = extractTitle(html);
  if (!title) {
    add('seo', 'title', 'FAIL', '缺少 <title>');
  } else {
    const len = title.length;
    if (len === 0) add('seo', 'title', 'FAIL', 'title 为空');
    else if (len < 10 || len > 70) add('seo', 'title', 'WARN', `title 长度 ${len}（建议 10–70）: "${title}"`);
    else add('seo', 'title', 'PASS', `title 长度 ${len}: "${title}"`);
  }

  const desc = extractMeta(html, 'description');
  if (desc == null) {
    add('seo', 'description', 'FAIL', '缺少 meta description');
  } else if (desc.length < 30 || desc.length > 170) {
    add('seo', 'description', 'WARN', `description 长度 ${desc.length}（建议 30–170）: "${desc}"`);
  } else {
    add('seo', 'description', 'PASS', `description 长度 ${desc.length}: "${desc}"`);
  }

  const canonical = extractCanonical(html);
  if (!canonical) {
    add('seo', 'canonical', 'FAIL', '缺少 canonical 链接');
  } else if (!/^https?:\/\//i.test(canonical)) {
    add('seo', 'canonical', 'WARN', `canonical 为相对地址: "${canonical}"`);
  } else {
    add('seo', 'canonical', 'PASS', `canonical: ${canonical}`);
  }

  const ogTitle = extractMeta(html, 'og:title');
  if (ogTitle == null || !ogTitle.trim()) {
    add('seo', 'og-title', 'FAIL', '缺少 og:title');
  } else {
    add('seo', 'og-title', 'PASS', `og:title: "${ogTitle}"`);
  }

  const blocks = extractJsonLdBlocks(html);
  if (!blocks.length) {
    add('seo', 'json-ld', 'WARN', '首页未发现 JSON-LD 结构化数据');
    return;
  }
  const bad = [];
  for (const [i, block] of blocks.entries()) {
    try {
      JSON.parse(block);
    } catch (e) {
      bad.push(`第 ${i + 1} 段解析失败: ${e.message}`);
    }
  }
  if (bad.length) {
    add('seo', 'json-ld', 'FAIL', `${blocks.length} 段 JSON-LD 中 ${bad.length} 段无法解析`, bad);
  } else {
    add('seo', 'json-ld', 'PASS', `${blocks.length} 段 JSON-LD 均可正常 JSON.parse`);
  }
}

async function checkSubpages(base) {
  for (const entry of SUBPAGES) {
    const url = entry.url || base + entry.path;
    const r = await get(url);
    const label = entry.url ? `${entry.path} → ${entry.url}` : entry.path;
    if (!r.ok) {
      add('subpages', 'subpage:' + entry.path, 'FAIL', `${label} 请求失败: ${r.error}`);
    } else if (r.status === 200) {
      add('subpages', 'subpage:' + entry.path, 'PASS', `200 ${label}（${r.ms} ms）`);
    } else if (r.status === 401 || r.status === 403) {
      add('subpages', 'subpage:' + entry.path, 'WARN', `${label} 返回 ${r.status}（需鉴权，可能为登录拦截页）`);
    } else if (r.status >= 300 && r.status < 400) {
      add('subpages', 'subpage:' + entry.path, 'WARN', `${label} 返回 ${r.status} 跳转至 ${r.finalUrl}`);
    } else {
      add('subpages', 'subpage:' + entry.path, 'FAIL', `${label} 返回 ${r.status}`);
    }
  }
}

async function checkNotFound(base) {
  const url = base + NOT_FOUND_PROBE;
  const r = await get(url);
  if (!r.ok) {
    add('not-found', 'probe', 'FAIL', `探测请求失败: ${r.error}`);
    return;
  }
  if (r.status === 404 || r.status === 410) {
    add('not-found', 'probe', 'PASS', `不存在路径返回 ${r.status}（未被 SPA 回退掩盖）`);
  } else if (r.status === 200) {
    add(
      'not-found',
      'probe',
      'FAIL',
      `不存在路径返回 200：Workers/静态层把未知路径回退到了站点外壳（SPA fallback），` +
        `真实 404 被掩盖；对 SEO 与可达性判断不利。`
    );
  } else if (r.status >= 300 && r.status < 400) {
    add(
      'not-found',
      'probe',
      'WARN',
      `不存在路径返回 ${r.status} 跳转至 ${r.finalUrl}（可能回退到首页，需确认是否为预期 404 行为）`
    );
  } else {
    add('not-found', 'probe', 'FAIL', `不存在路径返回非预期状态码: ${r.status}`);
  }
}

// ── 汇总与输出 ─────────────────────────────────────────────────────────────
function summarize() {
  const counts = { PASS: 0, WARN: 0, FAIL: 0 };
  for (const r of results) counts[r.status]++;
  return counts;
}

function printHuman() {
  const counts = summarize();
  const cats = [...new Set(results.map((r) => r.category))];
  for (const cat of cats) {
    console.log(`\n=== ${cat} ===`);
    for (const r of results.filter((x) => x.category === cat)) {
      const tag = r.status === 'PASS' ? '✓' : r.status === 'WARN' ? '!' : '✗';
      console.log(`  [${tag} ${r.status}] ${r.message}`);
      if (r.details && r.details.length) {
        for (const d of r.details) console.log(`      - ${d}`);
      }
    }
  }
  console.log('\n──────────────────────────────────────────────');
  console.log(`汇总: PASS ${counts.PASS} / WARN ${counts.WARN} / FAIL ${counts.FAIL}`);
}

async function main() {
  const opts = parseArgs(process.argv);
  const base = normalizeBase(opts.base);

  const homeRes = await checkHomepage(base);
  await checkSitemap(base);
  await checkHomeAssets(base, homeRes);
  checkSeo(homeRes);
  await checkSubpages(base);
  await checkNotFound(base);

  const counts = summarize();

  if (opts.json) {
    console.log(JSON.stringify({ base, time: new Date().toISOString(), counts, results }, null, 2));
  } else {
    printHuman();
  }

  process.exit(counts.FAIL > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error('验证脚本异常:', e && e.stack ? e.stack : e);
  process.exit(2);
});

#!/usr/bin/env node
/**
 * 合规批量内容采集工具（本地运行，零第三方依赖）
 *
 * 用法：
 *   node crawler.mjs crawl <urls.txt 或 URL1 URL2 ...> [--out 输出目录]
 *   node crawler.mjs import <pack目录> [--site my-website路径]
 *
 * 特性：
 *  - 抓取正文（去脚本/导航，转 Markdown-ish 文本）
 *  - 下载页面内图片与视频（可设单文件大小上限）
 *  - 限速 + 重试 + 基础 robots.txt 检查 + 正常 User-Agent（对目标站友好）
 *  - 产出结构化 pack：index.json + content/*.md + media/
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36 WorkBuddyContentPack/1.0 (personal-study-use)';
const DELAY_MS = 1500;        // 每个请求之间的间隔，对目标站友好
const MAX_FILE_MB = 60;       // 单个媒体文件上限（超过则只记录链接不下载）
const TIMEOUT_MS = 30000;
const RETRIES = 2;
const HERE = path.dirname(fileURLToPath(import.meta.url));

const sleep = ms => new Promise(r => setTimeout(r, ms));

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') args.out = argv[++i];
    else if (argv[i] === '--site') args.site = argv[++i];
    else args._.push(argv[i]);
  }
  return args;
}

async function fetchWithRetry(url, opts = {}, tries = RETRIES) {
  let lastErr;
  for (let i = 0; i <= tries; i++) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
      const res = await fetch(url, {
        ...opts,
        signal: ctrl.signal,
        headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6', ...(opts.headers || {}) },
        redirect: 'follow',
      });
      clearTimeout(t);
      return res;
    } catch (e) {
      lastErr = e;
      if (i < tries) await sleep(1000 * (i + 1));
    }
  }
  throw lastErr;
}

// ---- 基础 robots.txt 检查（只看 Disallow 全站/路径规则，宽松实现）----
const robotsCache = new Map();
async function robotsAllows(url) {
  const u = new URL(url);
  const base = u.origin;
  if (!robotsCache.has(base)) {
    try {
      const res = await fetchWithRetry(base + '/robots.txt', {}, 1);
      robotsCache.set(base, res.ok ? await res.text() : '');
    } catch { robotsCache.set(base, ''); }
  }
  const txt = robotsCache.get(base);
  if (!txt) return true;
  const disallow = [];
  for (const line of txt.split('\n')) {
    const m = line.match(/^\s*Disallow:\s*(\S*)/i);
    if (m && m[1]) disallow.push(m[1]);
  }
  // 通配全站
  if (disallow.includes('/')) return false;
  const p = u.pathname;
  return !disallow.some(d => p.startsWith(d));
}

// ---- HTML 清洗与提取 ----
function stripBlocks(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, '')
    .replace(/<(nav|footer|header|aside|form|iframe)[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');
}

function extractTitle(html) {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? m[1].replace(/\s+/g, ' ').trim() : '';
}

function htmlToText(block) {
  return block
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<h([1-6])[^>]*>/gi, (_, l) => '\n' + '#'.repeat(+l) + ' ')
    .replace(/<img[^>]*alt=["']([^"']*)["'][^>]*>/gi, '[图片: $1]')
    .replace(/<a[^>]*href=["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, '$2 ($1)')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

function extractMedia(html, baseUrl) {
  const found = new Map(); // absUrl -> {type}
  const add = (u, type) => {
    if (!u || u.startsWith('data:') || u.startsWith('#')) return;
    try {
      const abs = new URL(u, baseUrl).href;
      if (!/^https?:/.test(abs)) return;
      if (!found.has(abs)) found.set(abs, { url: abs, type });
    } catch {}
  };
  // img
  for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
    add(m[0].match(/\bsrc=["']([^"']+)["']/i)?.[1], 'image');
    const srcset = m[0].match(/\bsrcset=["']([^"']+)["']/i)?.[1];
    if (srcset) add(srcset.split(',')[0].trim().split(/\s+/)[0], 'image');
  }
  // video / source
  for (const m of html.matchAll(/<(video|source)\b[^>]*>/gi)) {
    add(m[0].match(/\bsrc=["']([^"']+)["']/i)?.[1], 'video');
    const poster = m[0].match(/\bposter=["']([^"']+)["']/i)?.[1];
    if (poster) add(poster, 'image');
  }
  // 直接链接到媒体文件
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"']+\.(?:mp4|webm|mov|mkv|m4v|jpg|jpeg|png|gif|webp|avif|mp3|m4a|wav|ogg|pdf))["'][^>]*>/gi)) {
    const ext = m[1].split('.').pop().toLowerCase();
    add(m[1], ['pdf'].includes(ext) ? 'file' : (['mp3','m4a','wav','ogg'].includes(ext) ? 'audio' : (['mp4','webm','mov','mkv','m4v'].includes(ext) ? 'video' : 'image')));
  }
  return [...found.values()];
}

// ---- 主流程 ----
async function crawl(inputs, outDir) {
  // 输入可以是文件（每行一个 URL）或直接 URL
  const urls = [];
  for (const item of inputs) {
    if (fs.existsSync(item) && fs.statSync(item).isFile()) {
      for (const line of fs.readFileSync(item, 'utf8').split('\n')) {
        const u = line.trim();
        if (u && !u.startsWith('#')) urls.push(u);
      }
    } else urls.push(item);
  }
  if (!urls.length) { console.error('没有可抓取的 URL'); process.exit(1); }

  const packName = 'pack-' + new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
  const packDir = path.join(outDir, packName);
  fs.mkdirSync(path.join(packDir, 'content'), { recursive: true });
  fs.mkdirSync(path.join(packDir, 'media'), { recursive: true });

  const index = { pack: packName, createdAt: new Date().toISOString(), pages: [], media: [] };
  let mediaIdx = 0;

  for (const url of urls) {
    console.log('== ' + url);
    const page = { url, ok: false };
    try {
      if (!(await robotsAllows(url))) {
        page.skipped = 'robots.txt 禁止抓取';
        index.pages.push(page);
        console.log('   跳过：robots.txt');
        continue;
      }
      await sleep(DELAY_MS);
      const res = await fetchWithRetry(url);
      const ctype = res.headers.get('content-type') || '';
      if (!res.ok || !ctype.includes('text/html')) {
        page.error = `HTTP ${res.status} (${ctype})`;
        index.pages.push(page);
        console.log('   失败：' + page.error);
        continue;
      }
      const html = await res.text();
      const title = extractTitle(html) || url;
      const body = htmlToText(stripBlocks(html));
      const slug = String(index.pages.length + 1).padStart(2, '0');
      const mdFile = `content/${slug}-${title.slice(0, 30).replace(/[\\/:*?"<>|\s]+/g, '_')}.md`;
      fs.writeFileSync(path.join(packDir, mdFile), `# ${title}\n\n> 来源：${url}\n> 抓取时间：${new Date().toISOString()}\n\n${body}\n`, 'utf8');

      page.ok = true;
      page.title = title;
      page.textLength = body.length;
      page.contentFile = mdFile;
      console.log(`   ✓ 正文 ${body.length} 字 → ${mdFile}`);

      // 媒体下载
      for (const media of extractMedia(html, url)) {
        await sleep(DELAY_MS);
        try {
          const head = await fetchWithRetry(media.url, { method: 'GET', headers: { Range: 'bytes=0-0' } }, 1);
          const cr = head.headers.get('content-range');
          const sizeMB = cr ? parseInt(cr.split('/')[1], 10) / 1048576 : NaN;
          if (!isNaN(sizeMB) && sizeMB > MAX_FILE_MB) {
            index.media.push({ ...media, sourcePage: url, downloaded: false, reason: `超过 ${MAX_FILE_MB}MB 上限(${sizeMB.toFixed(1)}MB)` });
            console.log(`   ⤴ 过大不下载 ${media.type}: ${media.url}`);
            continue;
          }
          const mres = await fetchWithRetry(media.url);
          if (!mres.ok) throw new Error('HTTP ' + mres.status);
          const buf = Buffer.from(await mres.arrayBuffer());
          if (buf.length > MAX_FILE_MB * 1048576) {
            index.media.push({ ...media, sourcePage: url, downloaded: false, reason: '超过大小上限' });
            continue;
          }
          const ext = (media.url.split('?')[0].split('.').pop() || 'bin').toLowerCase().slice(0, 5);
          const fname = `media/${String(++mediaIdx).padStart(3, '0')}-${media.type}.${ext}`;
          fs.writeFileSync(path.join(packDir, fname), buf);
          index.media.push({ ...media, sourcePage: url, downloaded: true, file: fname, bytes: buf.length });
          console.log(`   ⬇ ${fname} (${(buf.length / 1024).toFixed(0)}KB)`);
        } catch (e) {
          index.media.push({ ...media, sourcePage: url, downloaded: false, reason: String(e.message || e) });
          console.log('   ✗ 媒体失败 ' + media.url + ' ' + e.message);
        }
      }
    } catch (e) {
      page.error = String(e.message || e);
      console.log('   ✗ ' + page.error);
    }
    index.pages.push(page);
  }

  fs.writeFileSync(path.join(packDir, 'index.json'), JSON.stringify(index, null, 2), 'utf8');
  console.log(`\n完成：${packDir}`);
  console.log(`页面 ${index.pages.filter(p => p.ok).length}/${index.pages.length}，媒体 ${index.media.filter(m => m.downloaded).length}/${index.media.length}`);
  console.log(`下一步导入小站：node crawler.mjs import "${packDir}"`);
}

// ---- 导入小站 ----
async function importPack(packDir, siteDir) {
  if (!fs.existsSync(path.join(packDir, 'index.json'))) {
    console.error('不是有效的 pack 目录（缺 index.json）'); process.exit(1);
  }
  const dest = path.join(siteDir, 'public', 'downloads', path.basename(packDir));
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(packDir, dest, { recursive: true });

  // 打 zip（用 PowerShell，Windows 自带）
  const { execFileSync } = await import('node:child_process');
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-Command',
      `Compress-Archive -Path '${dest}\\*' -DestinationPath '${dest}.zip' -Force`], { stdio: 'ignore' });
    console.log('已生成整包 zip: ' + dest + '.zip');
  } catch { console.log('zip 打包失败（不影响文件夹下载）'); }

  // 更新索引 downloads.json
  const indexPath = path.join(siteDir, 'public', 'downloads', 'downloads.json');
  const list = fs.existsSync(indexPath) ? JSON.parse(fs.readFileSync(indexPath, 'utf8')) : [];
  const meta = JSON.parse(fs.readFileSync(path.join(packDir, 'index.json'), 'utf8'));
  const entry = {
    id: path.basename(packDir),
    createdAt: meta.createdAt,
    pages: meta.pages.filter(p => p.ok).length,
    media: meta.media.filter(m => m.downloaded).length,
    zip: `${path.basename(packDir)}.zip`,
  };
  const existing = list.findIndex(x => x.id === entry.id);
  if (existing >= 0) list[existing] = entry; else list.unshift(entry);
  fs.writeFileSync(indexPath, JSON.stringify(list, null, 2), 'utf8');
  console.log('已导入并更新索引：' + indexPath);
  console.log('部署到 Vercel 后即可在 /downloads.html 页面下载。');
}

const [cmd, ...rest] = process.argv.slice(2);
const args = parseArgs(rest);
if (cmd === 'crawl') {
  const out = args.out || path.join(HERE, 'packs');
  await crawl(args._, out);
} else if (cmd === 'import') {
  const site = args.site || 'C:/Users/wq/WorkBuddy/2026-11-11-17-48-34/my-website';
  await importPack(args._[0], site);
} else {
  console.log('用法:\n  node crawler.mjs crawl <urls.txt | URL...> [--out 目录]\n  node crawler.mjs import <pack目录> [--site 小站路径]');
}

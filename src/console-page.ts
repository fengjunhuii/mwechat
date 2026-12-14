/**
 * GET / 返回的正式单文件控制台页（规格 §3.1 C-12/C-13、§4 流程 1/4）。
 * 防 XSS 纪律：全部外部内容经 textContent 渲染，页面零 innerHTML/insertAdjacentHTML/eval（单测锁定）。
 * String.raw 承载：页面内禁反引号与 ${，客户端 JS 全用字符串拼接。
 */
export const CONSOLE_PAGE_HTML = String.raw`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<title>鲸吞控制台</title>
<style>
:root{--bg:#f7f4ee;--surface:#fffdf9;--surface2:#f1ece2;--border:#e4ded0;--border-strong:#d6cfbe;--text:#26221c;--muted:#8d8574;--accent:#b0532c;--accent-soft:#f3e2d8;--ok:#3e7d54;--warn:#a4762a;--err:#b34741;--serif:Georgia,'Source Han Serif SC','Noto Serif SC','STSong','SimSun',serif}
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;display:flex;min-height:100vh;background:var(--bg);color:var(--text);font:14px/1.65 system-ui,-apple-system,'Segoe UI','Microsoft YaHei',sans-serif}
.shell{display:flex;width:100%}
.sidebar{width:216px;flex-shrink:0;border-right:1px solid var(--border);padding:22px 14px 18px;display:flex;flex-direction:column;gap:20px;position:sticky;top:0;height:100vh}
.brand{display:flex;align-items:center;gap:10px;padding:0 6px}
.mark{font-size:18px;color:var(--accent)}
header h1,.brand h1{font:600 19px/1.25 var(--serif);margin:0;letter-spacing:.02em}
.tagline{margin:3px 0 0;font-size:10.5px;color:var(--muted);letter-spacing:.1em}
nav{display:flex;flex-direction:column;gap:4px}
nav button{display:block;width:100%;text-align:left;background:none;border:none;color:var(--muted);padding:9px 12px;font:inherit;border-radius:8px;cursor:pointer;letter-spacing:.04em;transition:color .15s,background .15s}
nav button:hover{color:var(--text);background:var(--surface2)}
nav button[aria-selected='true']{color:var(--accent);background:var(--accent-soft);font-weight:600}
.side-foot{margin-top:auto;display:flex;flex-direction:column;gap:8px;padding:0 6px}
.conn{font-size:12px;color:var(--muted);display:inline-flex;align-items:center;gap:7px}
.dot{width:8px;height:8px;border-radius:50%;background:var(--muted);display:inline-block}
.dot.ok{background:var(--ok)}.dot.err{background:var(--err)}.dot.warn{background:var(--warn)}
.side-ver{margin:0;font-size:11px;color:var(--muted);letter-spacing:.05em}
.main-wrap{flex:1;min-width:0;padding:26px 30px 36px;display:flex;flex-direction:column}
footer{margin-top:auto;padding-top:16px;text-align:right;font-size:12px;color:var(--muted);letter-spacing:.06em}
.eyebrow{display:flex;align-items:baseline;gap:10px;margin:0 0 16px;font:600 16px/1 var(--serif);letter-spacing:.04em}
.eyebrow .num{font-size:12px;color:var(--accent);letter-spacing:.14em}
.eyebrow::after{content:'';flex:1;height:1px;background:var(--border)}
.toolbar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px}
.toolbar label{display:inline-flex;align-items:center;gap:6px;color:var(--muted);font-size:13px}
button.act{background:var(--surface);border:1px solid var(--border-strong);color:var(--text);border-radius:8px;padding:7px 14px;font:inherit;cursor:pointer;transition:border-color .15s,color .15s,background .15s}
button.act:hover{border-color:var(--accent);color:var(--accent)}
button.act:disabled{opacity:.45;cursor:default}
button.primary{background:var(--accent);border-color:var(--accent);color:#fff;font-weight:600}
button.primary:hover{background:#9a4825;color:#fff;border-color:#9a4825}
button.danger{color:var(--err);border-color:#dfc4c0}
button.danger.armed{background:var(--err);color:#fff;border-color:var(--err);font-weight:600}
.msg{min-height:1.2em;margin:6px 0;font-size:13px;color:var(--muted);white-space:pre-wrap}
.msg.ok{color:var(--ok)}.msg.err{color:var(--err)}.msg.warn{color:var(--warn)}
.banner{border:1px solid #e0cfa4;background:#f9f0da;color:#8a6414;border-radius:10px;padding:10px 14px;margin-bottom:14px}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:12px}
.card{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:14px 16px;box-shadow:0 1px 2px rgba(60,50,30,.04)}
.card .k{font-size:11px;color:var(--muted);letter-spacing:.1em;margin-bottom:6px}
.card .v{font:600 20px/1.35 var(--serif);overflow-wrap:anywhere}
.card .v.ok{color:var(--ok)}.card .v.err{color:var(--err)}.card .v.warn{color:var(--warn)}
.pipeline{font-size:13px;color:var(--muted);border-left:3px solid var(--accent);padding:2px 0 2px 12px;margin:16px 0 0;white-space:pre-wrap;font-style:italic}
fieldset{border:none;border-top:1px solid var(--border);margin:0 0 20px;padding:16px 0 0}
fieldset legend{font:600 14px/1 var(--serif);color:var(--text);padding:0 12px 0 0;background:var(--bg);position:relative;top:-2px}
legend .lg-num{color:var(--accent);font-size:12px;letter-spacing:.12em;margin-right:8px}
label.f{display:block;margin:10px 0;color:var(--muted);font-size:13px}
label.f>input,label.f>textarea{display:block;width:100%;margin-top:5px;background:var(--surface);border:1px solid var(--border-strong);color:var(--text);border-radius:8px;padding:8px 11px;font:inherit;transition:border-color .15s,box-shadow .15s}
label.f>input:focus,label.f>textarea:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}
label.check{display:flex;align-items:center;gap:8px;color:var(--text);margin:10px 0}
.retry-row{display:flex;gap:8px;align-items:center;margin-top:4px}
.retry-row input{width:90px;background:var(--surface);border:1px solid var(--border-strong);color:var(--text);border-radius:8px;padding:8px 11px;font:inherit}
.badge{display:inline-block;font-size:11px;color:var(--warn);background:#f6ecd9;border:1px solid #e4d3ac;border-radius:999px;padding:1px 8px;margin-left:8px;vertical-align:1px}
#cfg-form{max-width:780px}
.save-row{display:flex;gap:10px;border-bottom:1px dashed var(--border);padding:6px 0;font-size:13px}
.save-row .key{color:var(--muted);min-width:200px;overflow-wrap:anywhere}
.save-row .ok{color:var(--ok)}.save-row .warn{color:var(--warn)}.save-row .err{color:var(--err)}
.mats-grid{display:grid;grid-template-columns:minmax(0,4fr) minmax(0,6fr);gap:18px;align-items:start}
.table-wrap{border:1px solid var(--border);border-radius:12px;overflow:auto;max-height:calc(100vh - 190px);background:var(--surface)}
table{width:100%;border-collapse:separate;border-spacing:0;font-size:13px;background:var(--surface)}
th,td{border-bottom:1px solid var(--border);padding:9px 12px;text-align:left;vertical-align:top}
th{color:var(--muted);font-weight:600;font-size:11px;letter-spacing:.1em;background:var(--surface2);position:sticky;top:0}
tr:last-child td{border-bottom:none}
tbody tr:hover td{background:#faf6ee}
.name-btn{background:none;border:none;color:var(--accent);cursor:pointer;padding:0;font:inherit;text-align:left;overflow-wrap:anywhere}
.name-btn:hover{text-decoration:underline}
#mat-detail{position:sticky;top:20px;background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:16px;max-height:calc(100vh - 70px);overflow:auto}
#mat-name{font:600 16px/1.4 var(--serif);margin:0 0 10px;overflow-wrap:anywhere}
pre{background:var(--surface2);border:1px solid var(--border);border-radius:10px;padding:12px 14px;overflow:auto;max-height:460px;white-space:pre-wrap;overflow-wrap:anywhere;font:12.5px/1.65 ui-monospace,'Cascadia Mono',Consolas,monospace;color:#3d382f}
#logs-out{max-height:calc(100vh - 220px)}
.hint{color:var(--muted);font-size:12px}
#view-token{max-width:440px;margin:48px auto 0;background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:28px;box-shadow:0 2px 10px rgba(60,50,30,.05)}
#view-token h2{font:600 20px/1.3 var(--serif);margin:0 0 10px}
#token-input{width:100%;background:var(--surface);border:1px solid var(--border-strong);color:var(--text);border-radius:8px;padding:9px 11px;font:inherit;margin:12px 0}
#token-input:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}
@media (max-width:900px){
  body{flex-direction:column}
  .sidebar{position:static;width:auto;height:auto;flex-direction:row;align-items:center;border-right:none;border-bottom:1px solid var(--border);padding:12px 16px;gap:14px}
  nav{flex-direction:row;flex-wrap:wrap;gap:2px}
  nav button{width:auto;padding:7px 12px}
  .side-foot{margin:0 0 0 auto;flex-direction:row;align-items:center}
  .main-wrap{padding:18px 16px 28px}
  .mats-grid{grid-template-columns:1fr}
  #mat-detail{position:static;max-height:none}
}
</style>
</head>
<body>
<div class="shell">
<aside class="sidebar">
  <div class="brand">
    <span class="mark">✦</span>
    <div>
      <h1>鲸吞控制台</h1>
      <p class="tagline">WECHAT KB BOT</p>
    </div>
  </div>
  <nav id="tabs" hidden>
    <button type="button" data-tab="overview" aria-selected="true">概览</button>
    <button type="button" data-tab="settings" aria-selected="false">设置</button>
    <button type="button" data-tab="materials" aria-selected="false">素材</button>
    <button type="button" data-tab="logs" aria-selected="false">日志</button>
  </nav>
  <div class="side-foot">
    <span class="conn"><span class="dot" id="conn-dot"></span><span id="conn-text">未连接</span></span>
    <p class="side-ver">127.0.0.1:6178</p>
  </div>
</aside>
<div class="main-wrap">

<section id="view-token">
  <h2>访问令牌</h2>
  <p class="hint">首次使用：从服务端 data/console-token 文件复制 64 位 token 粘贴到下方。token 只存本浏览器 localStorage。</p>
  <form id="token-form">
    <input id="token-input" type="password" autocomplete="off" placeholder="粘贴 token">
    <button type="submit" class="act primary" id="token-save">保存并进入</button>
  </form>
  <p id="token-msg" class="msg"></p>
</section>

<main id="app" hidden>
  <section id="view-overview" class="view">
    <p class="eyebrow"><span class="num">01</span>运行状态</p>
    <div class="toolbar">
      <label><input type="checkbox" id="auto-refresh" checked> 自动刷新（10 秒）</label>
      <button type="button" class="act" id="btn-refresh">立即刷新</button>
      <button type="button" class="act" id="btn-ingest">触发同步</button>
      <button type="button" class="act danger" id="btn-restart">重启服务</button>
    </div>
    <p id="ov-msg" class="msg"></p>
    <div id="restart-banner" class="banner" hidden>服务重启中，watchdog 拉起中（最长 5 分钟）。页面将每 5 秒自动探测恢复。</div>
    <div id="cards" class="cards"></div>
    <p id="pipeline-line" class="pipeline"></p>
  </section>

  <section id="view-settings" class="view" hidden>
    <p class="eyebrow"><span class="num">02</span>服务设置</p>
    <p id="cfg-msg" class="msg"></p>
    <form id="cfg-form">
      <fieldset>
        <legend><span class="lg-num">01</span>LLM（改后需重启）</legend>
        <label class="f">Base URL（https:// 开头）<span class="badge">需重启</span>
          <input id="cfg-llm-base-url" type="text" autocomplete="off">
        </label>
        <label class="f">API Key（留空 = 不修改）<span class="badge">需重启</span>
          <input id="cfg-llm-api-key" type="password" autocomplete="new-password" placeholder="未配置">
        </label>
        <label class="f">对话模型 text_model<span class="badge">需重启</span>
          <input id="cfg-llm-text-model" type="text" autocomplete="off">
        </label>
        <label class="f">视觉模型 vision_model<span class="badge">需重启</span>
          <input id="cfg-llm-vision-model" type="text" autocomplete="off">
        </label>
      </fieldset>
      <fieldset>
        <legend><span class="lg-num">02</span>调度</legend>
        <label class="f">收录 cron（分 时 * * *）
          <input id="cfg-schedule-ingest-cron" type="text" autocomplete="off">
        </label>
        <label class="f">范围 scope（≤200 字符）
          <textarea id="cfg-schedule-scope" rows="3"></textarea>
        </label>
      </fieldset>
      <fieldset>
        <legend><span class="lg-num">03</span>去重 / 限额</legend>
        <label class="f">去重窗口天数（1–365）
          <input id="cfg-dedup-window-days" type="number">
        </label>
        <label class="f">图片上限 MB（1–100）
          <input id="cfg-limits-image-max-mb" type="number">
        </label>
        <label class="f">OCR 最少字符（0–1000）
          <input id="cfg-limits-ocr-min-chars" type="number">
        </label>
        <label class="f">正文最少字符（0–10000）
          <input id="cfg-limits-body-min-chars" type="number">
        </label>
        <label class="f">抓取超时秒（5–120）
          <input id="cfg-limits-fetch-timeout-s" type="number">
        </label>
      </fieldset>
      <fieldset>
        <legend><span class="lg-num">04</span>翻译 / 重试</legend>
        <label class="check"><input id="cfg-translate-enabled" type="checkbox"> 启用翻译</label>
        <div class="f">重试退避秒 ×3（每个 1–600）
          <div class="retry-row">
            <input id="cfg-retry-0" type="number" aria-label="退避第 1 次">
            <input id="cfg-retry-1" type="number" aria-label="退避第 2 次">
            <input id="cfg-retry-2" type="number" aria-label="退避第 3 次">
          </div>
        </div>
      </fieldset>
      <div class="toolbar">
        <button type="submit" class="act primary" id="btn-save">保存</button>
        <button type="button" class="act" id="btn-test">测试连接</button>
        <button type="button" class="act" id="btn-defaults">恢复默认</button>
      </div>
    </form>
    <p id="test-result" class="msg"></p>
    <div id="save-results"></div>
  </section>

  <section id="view-materials" class="view" hidden>
    <p class="eyebrow"><span class="num">03</span>素材库</p>
    <div class="mats-grid">
      <div class="mats-list">
        <div class="toolbar"><button type="button" class="act" id="btn-mats-refresh">刷新列表</button><span class="hint">点击文件名在右侧查看内容</span></div>
        <p id="mats-msg" class="msg"></p>
        <div class="table-wrap">
          <table>
            <thead><tr><th>文件名</th><th>状态</th><th>类型</th><th>创建时间</th><th>大小</th></tr></thead>
            <tbody id="mats-body"></tbody>
          </table>
        </div>
      </div>
      <aside id="mat-detail" hidden>
        <h3 id="mat-name"></h3>
        <p class="hint">Frontmatter</p>
        <pre id="mat-fm"></pre>
        <p class="hint">正文预览（前 2000 字符）</p>
        <pre id="mat-body"></pre>
        <p><button type="button" class="act" id="btn-mat-close">关闭详情</button></p>
      </aside>
    </div>
  </section>

  <section id="view-logs" class="view" hidden>
    <p class="eyebrow"><span class="num">04</span>服务日志</p>
    <div class="toolbar">
      <button type="button" class="act" data-log="bot">bot.log</button>
      <button type="button" class="act" data-log="watchdog">watchdog.log</button>
      <button type="button" class="act" data-log="ingest-last">ingest-last.log</button>
    </div>
    <p id="logs-msg" class="msg"></p>
    <pre id="logs-out"></pre>
  </section>
</main>

<footer>✦ 鲸吞 · WeChat KB Bot Console</footer>
</div>
</div>

<script>
'use strict';
var TOKEN_KEY = 'wekb.token';
var TAB_KEY = 'wekb.tab';
var AUTO_KEY = 'wekb.autorefresh';
var REFRESH_MS = 10000;
var RECONNECT_MS = 5000;
var RECONNECT_MAX_TRIES = 100;

var DEFAULTS = {
  'llm.base_url': '',
  'llm.text_model': '',
  'llm.vision_model': '',
  'dedup.window_days': 30,
  'limits.image_max_mb': 20,
  'limits.ocr_min_chars': 10,
  'limits.body_min_chars': 200,
  'limits.fetch_timeout_s': 20,
  'retry.backoff_seconds': [10, 60, 300],
  'translate.enabled': true,
  'schedule.ingest_cron': '0 22 * * *',
  'schedule.scope': '全队列消化模式：优先处理 _raw/wechat/ 的新增微信素材，然后继续处理队列剩余项，接近上下文极限前持久化队列续跑。不要向用户询问处理范围，直接按此执行'
};

var currentTab = 'overview';
var memoryToken = '';
var cfgDirty = false;
var restarting = false;
var restartTimer = null;
var restartTries = 0;
var armTimer = null;
var matsLoaded = false;

function gid(id) { return document.getElementById(id); }
function el(tag, cls, text) {
  var n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
}
function setMsg(id, text, cls) {
  var n = gid(id);
  n.textContent = text;
  n.className = 'msg' + (cls ? ' ' + cls : '');
}
function setConn(state, text) {
  gid('conn-dot').className = 'dot' + (state ? ' ' + state : '');
  gid('conn-text').textContent = text;
}
function setBusy(btn, busy) { if (btn) btn.disabled = busy; }

function lsGet(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
function lsSet(key, value) { try { localStorage.setItem(key, value); return true; } catch (e) { return false; } }

function currentToken() { return lsGet(TOKEN_KEY) || memoryToken; }

function onUnauthorized() {
  lsSet(TOKEN_KEY, '');
  memoryToken = '';
  restarting = false;
  gid('restart-banner').hidden = true;
  clearResults();
  if (restartTimer) { clearInterval(restartTimer); restartTimer = null; }
  showTokenView('登录已失效，请重新输入 token');
}

function api(path, opts) {
  opts = opts || {};
  var headers = opts.headers ? Object.assign({}, opts.headers) : {};
  headers['Authorization'] = 'Bearer ' + currentToken();
  var init = { method: opts.method || 'GET', headers: headers };
  if (opts.body !== undefined) init.body = opts.body;
  return fetch(path, init).then(function (res) {
    return res.text().then(function (text) {
      var body = null;
      if (text) { try { body = JSON.parse(text); } catch (e) { body = null; } }
      return { status: res.status, body: body };
    });
  });
}

function humanError(status, body, fallback) {
  if (body && body.error) return String(body.error);
  if (status === 401) return '未授权：token 缺失或无效';
  if (status === 404) return '资源不存在';
  if (status === 409) return '管线正在运行中';
  if (status === 502) return '上游调用失败';
  return fallback || ('请求失败（HTTP ' + status + '）');
}
function networkError() { return '服务不可达（服务可能正在重启），请稍后重试'; }

function fmtUptime(s) {
  if (typeof s !== 'number' || !isFinite(s)) return '—';
  var h = Math.floor(s / 3600);
  var m = Math.floor((s % 3600) / 60);
  var sec = s % 60;
  if (h > 0) return h + ' 小时 ' + m + ' 分';
  if (m > 0) return m + ' 分 ' + sec + ' 秒';
  return sec + ' 秒';
}
function fmtBytes(n) {
  if (typeof n !== 'number' || !isFinite(n)) return '—';
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1048576).toFixed(1) + ' MB';
}
function fmtCreated(s) {
  if (typeof s !== 'string' || !s) return '—';
  return s.split('T').join(' ').slice(0, 16);
}

// ---------- token 流程（规格 §4-1） ----------

function showTokenView(msg) {
  gid('view-token').hidden = false;
  gid('tabs').hidden = true;
  gid('app').hidden = true;
  setConn('', '未连接');
  if (msg) setMsg('token-msg', msg, 'err'); else setMsg('token-msg', '', '');
}

function enterApp() {
  gid('view-token').hidden = true;
  gid('tabs').hidden = false;
  gid('app').hidden = false;
  var saved = lsGet(TAB_KEY);
  showTab(saved === 'settings' || saved === 'materials' || saved === 'logs' ? saved : 'overview');
}

function probeAndEnter() {
  api('/api/status').then(function (r) {
    if (r.status === 200) { enterApp(); }
    else if (r.status === 401) { lsSet(TOKEN_KEY, ''); memoryToken = ''; showTokenView('已保存的 token 无效，请从 data/console-token 重新复制'); }
    else { showTokenView('服务响应异常（HTTP ' + r.status + '）'); }
  }).catch(function () { showTokenView('服务不可达，请确认服务已启动后重试'); });
}

// ---------- 页签（C-12 四页签导航） ----------

var TAB_IDS = ['overview', 'settings', 'materials', 'logs'];

function showTab(name) {
  currentTab = name;
  for (var i = 0; i < TAB_IDS.length; i++) {
    gid('view-' + TAB_IDS[i]).hidden = TAB_IDS[i] !== name;
  }
  var btns = gid('tabs').querySelectorAll('button[data-tab]');
  for (var j = 0; j < btns.length; j++) {
    btns[j].setAttribute('aria-selected', btns[j].getAttribute('data-tab') === name ? 'true' : 'false');
  }
  lsSet(TAB_KEY, name);
  if (name === 'overview') refreshStatus();
  if (name === 'settings' && !cfgDirty) loadConfigFields();
  if (name === 'materials' && !matsLoaded) loadMaterials();
  if (name === 'logs' && !gid('logs-out').textContent && !gid('logs-msg').textContent) loadLog('bot');
}

// ---------- 概览（数据=规格 C-3/§5.1 status） ----------

function refreshStatus() {
  return api('/api/status').then(function (r) {
    if (r.status === 200) {
      renderStatus(r.body);
      setConn('ok', '已连接');
    } else if (r.status === 401) {
      onUnauthorized();
    } else {
      setConn('err', '连接异常');
      setMsg('ov-msg', humanError(r.status, r.body), 'err');
    }
  }).catch(function () {
    setConn('err', '连接失败');
    if (!restarting) setMsg('ov-msg', networkError(), 'err');
  });
}

function renderStatus(d) {
  var cards = [
    ['网关', d.online ? '在线' : '离线', d.online ? 'ok' : 'err'],
    ['运行时长', fmtUptime(d.uptime_s), ''],
    ['心跳秒龄', d.heartbeat_age_s === null || d.heartbeat_age_s === undefined ? '—' : d.heartbeat_age_s + ' 秒', ''],
    ['队列积压', String(d.backlog), d.backlog > 0 ? 'warn' : ''],
    ['今日收录', String(d.today_done), ''],
    ['素材总数', String(d.materials_total), ''],
    ['今日 LLM 调用', String(d.llm_calls_today), ''],
    ['绑定账号', d.bound_account_masked || '未绑定', ''],
    ['看门狗', d.watchdog && d.watchdog.registered ? '已注册（每 ' + d.watchdog.check_interval_s + ' 秒检查）' : '未注册', d.watchdog && d.watchdog.registered ? 'ok' : 'warn']
  ];
  var wrap = gid('cards');
  while (wrap.firstChild) wrap.removeChild(wrap.firstChild);
  for (var i = 0; i < cards.length; i++) {
    var card = el('div', 'card');
    card.appendChild(el('div', 'k', cards[i][0]));
    card.appendChild(el('div', 'v' + (cards[i][2] ? ' ' + cards[i][2] : ''), cards[i][1]));
    wrap.appendChild(card);
  }
  var pv = d.paths;
  if (pv) {
    var pathCards = [
      ['EXE 路径', pv.exe_path || ''],
      ['数据根', pv.root],
      ['配置文件', pv.config],
      ['密钥文件', pv.env],
      ['数据目录', pv.data],
      ['日志目录', pv.logs],
      ['知识库根', pv.kb_root],
      ['控制台地址', pv.console_url]
    ];
    for (var j = 0; j < pathCards.length; j++) {
      if (!pathCards[j][1]) continue;
      var pcard = el('div', 'card');
      pcard.title = pathCards[j][1];
      pcard.appendChild(el('div', 'k', pathCards[j][0]));
      pcard.appendChild(el('div', 'v', pathCards[j][1]));
      wrap.appendChild(pcard);
    }
  }
  gid('pipeline-line').textContent = d.pipeline_line || '—';
}

function triggerIngest() {
  var btn = gid('btn-ingest');
  setBusy(btn, true);
  api('/api/ingest/now', { method: 'POST' }).then(function (r) {
    if (r.status === 202) setMsg('ov-msg', '已触发同步（完成通知见微信）', 'ok');
    else if (r.status === 401) onUnauthorized();
    else setMsg('ov-msg', humanError(r.status, r.body, '触发失败'), r.status === 409 ? 'warn' : 'err');
  }).catch(function () { setMsg('ov-msg', networkError(), 'err'); })
    .finally(function () { setBusy(btn, false); });
}

// ---------- 重启流程（规格 §4-4，两段确认防误触） ----------

function disarmRestart() {
  var btn = gid('btn-restart');
  btn.classList.remove('armed');
  btn.textContent = '重启服务';
  if (armTimer) { clearTimeout(armTimer); armTimer = null; }
}

function onRestartClick() {
  var btn = gid('btn-restart');
  if (!btn.classList.contains('armed')) {
    btn.classList.add('armed');
    btn.textContent = '确认重启？再点一次执行';
    armTimer = setTimeout(disarmRestart, 5000);
    return;
  }
  disarmRestart();
  setBusy(btn, true);
  api('/api/service/restart', { method: 'POST', headers: { 'X-Confirm': 'restart' } }).then(function (r) {
    if (r.status === 202) {
      restarting = true;
      restartTries = 0;
      gid('restart-banner').hidden = false;
      setConn('warn', '重启中…');
      setMsg('ov-msg', '', '');
      startReconnectPoll();
    } else if (r.status === 401) {
      onUnauthorized();
    } else {
      setMsg('ov-msg', humanError(r.status, r.body, '重启请求失败'), 'err');
    }
  }).catch(function () { setMsg('ov-msg', networkError(), 'err'); })
    .finally(function () { setBusy(btn, false); });
}

function startReconnectPoll() {
  if (restartTimer) clearInterval(restartTimer);
  restartTimer = setInterval(function () {
    restartTries++;
    api('/api/status').then(function (r) {
      if (r.status === 200) {
        clearInterval(restartTimer);
        restartTimer = null;
        restarting = false;
        gid('restart-banner').hidden = true;
        setConn('ok', '已连接');
        setMsg('ov-msg', '服务已恢复', 'ok');
        refreshStatus();
      } else if (r.status === 401) {
        onUnauthorized();
      }
    }).catch(function () {});
    if (restartTries >= RECONNECT_MAX_TRIES) {
      clearInterval(restartTimer);
      restartTimer = null;
      restarting = false;
      gid('restart-banner').hidden = true;
      setConn('err', '连接失败');
      setMsg('ov-msg', '超过 8 分钟未恢复：请检查 watchdog 计划任务与服务日志', 'err');
    }
  }, RECONNECT_MS);
}

// ---------- 设置（规格 C-13 / §5.2） ----------

var FIELD_KEYS = ['llm.base_url', 'llm.text_model', 'llm.vision_model', 'dedup.window_days',
  'limits.image_max_mb', 'limits.ocr_min_chars', 'limits.body_min_chars', 'limits.fetch_timeout_s',
  'schedule.ingest_cron', 'schedule.scope'];
var FIELD_INPUT = {
  'llm.base_url': 'cfg-llm-base-url',
  'llm.text_model': 'cfg-llm-text-model',
  'llm.vision_model': 'cfg-llm-vision-model',
  'dedup.window_days': 'cfg-dedup-window-days',
  'limits.image_max_mb': 'cfg-limits-image-max-mb',
  'limits.ocr_min_chars': 'cfg-limits-ocr-min-chars',
  'limits.body_min_chars': 'cfg-limits-body-min-chars',
  'limits.fetch_timeout_s': 'cfg-limits-fetch-timeout-s',
  'schedule.ingest_cron': 'cfg-schedule-ingest-cron',
  'schedule.scope': 'cfg-schedule-scope'
};

function loadConfigFields() {
  api('/api/config').then(function (r) {
    if (r.status !== 200) {
      if (r.status === 401) onUnauthorized();
      else setMsg('cfg-msg', humanError(r.status, r.body, '配置读取失败'), 'err');
      return;
    }
    var c = r.body.config || {};
    for (var i = 0; i < FIELD_KEYS.length; i++) {
      var key = FIELD_KEYS[i];
      var input = gid(FIELD_INPUT[key]);
      var value = c;
      var parts = key.split('.');
      for (var p = 0; p < parts.length; p++) value = value ? value[parts[p]] : undefined;
      input.value = value === null || value === undefined ? '' : String(value);
    }
    var retry = (c.retry && c.retry.backoff_seconds) || [];
    gid('cfg-retry-0').value = retry[0] === undefined ? '' : String(retry[0]);
    gid('cfg-retry-1').value = retry[1] === undefined ? '' : String(retry[1]);
    gid('cfg-retry-2').value = retry[2] === undefined ? '' : String(retry[2]);
    gid('cfg-translate-enabled').checked = !!(c.translate && c.translate.enabled);
    var keyInput = gid('cfg-llm-api-key');
    keyInput.value = '';
    var configured = c.llm && c.llm.api_key && c.llm.api_key.configured;
    keyInput.placeholder = configured ? '已配置（输入新值可更换）' : '未配置';
    cfgDirty = false;
    setMsg('cfg-msg', '', '');
  }).catch(function () { setMsg('cfg-msg', networkError(), 'err'); });
}

function collectUpdates() {
  var updates = {};
  for (var i = 0; i < FIELD_KEYS.length; i++) {
    var key = FIELD_KEYS[i];
    if (key === 'schedule.scope') {
      updates[key] = gid('cfg-schedule-scope').value.trim();
    } else if (key === 'llm.base_url' || key === 'llm.text_model' || key === 'llm.vision_model') {
      // 留空=不改（同 api_key 语义）：恢复默认回填空串时不发这些键，服务端拒空串
      var v = gid(FIELD_INPUT[key]).value.trim();
      if (v === '') continue;
      updates[key] = v;
    } else if (key === 'schedule.ingest_cron') {
      updates[key] = gid(FIELD_INPUT[key]).value.trim();
    } else {
      var raw = gid(FIELD_INPUT[key]).value.trim();
      if (raw === '') return null;
      updates[key] = Number(raw);
    }
  }
  var r0 = gid('cfg-retry-0').value.trim();
  var r1 = gid('cfg-retry-1').value.trim();
  var r2 = gid('cfg-retry-2').value.trim();
  if (r0 === '' || r1 === '' || r2 === '') return null;
  updates['retry.backoff_seconds'] = [Number(r0), Number(r1), Number(r2)];
  updates['translate.enabled'] = gid('cfg-translate-enabled').checked;
  var apiKey = gid('cfg-llm-api-key').value;
  if (apiKey.length > 0) updates['llm.api_key'] = apiKey;
  return updates;
}

function clearResults() {
  var wrap = gid('save-results');
  while (wrap.firstChild) wrap.removeChild(wrap.firstChild);
}

function renderResults(results, batchOk) {
  clearResults();
  var wrap = gid('save-results');
  if (!results || results.length === 0) {
    wrap.appendChild(el('div', 'save-row', '（无逐键结果）'));
    return;
  }
  for (var i = 0; i < results.length; i++) {
    var r = results[i];
    var row = el('div', 'save-row');
    row.appendChild(el('span', 'key', r.key));
    if (r.ignored) row.appendChild(el('span', 'warn', '已忽略'));
    else if (r.error) row.appendChild(el('span', 'err', r.error));
    else if (!batchOk) row.appendChild(el('span', 'err', '未写入（任一键校验失败，整体不落盘）'));
    else if (r.written && r.hot) row.appendChild(el('span', 'ok', '已生效'));
    else if (r.written) row.appendChild(el('span', 'warn', '需重启'));
    else row.appendChild(el('span', 'err', '未写入'));
    wrap.appendChild(row);
  }
}

function saveConfig(ev) {
  ev.preventDefault();
  var updates = collectUpdates();
  if (updates === null) {
    setMsg('cfg-msg', '数字字段需填全（含重试退避三个值）；留空不改：API Key 与 LLM Base URL/模型三项', 'warn');
    return;
  }
  var btn = gid('btn-save');
  setBusy(btn, true);
  api('/api/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(updates) }).then(function (r) {
    if (r.status === 200) {
      renderResults(r.body && r.body.results, true);
      setMsg('cfg-msg', '已保存', 'ok');
      loadConfigFields();
    } else if (r.status === 400) {
      renderResults(r.body && r.body.results, false);
      setMsg('cfg-msg', (r.body && r.body.error) || '配置校验失败，未写入', 'err');
    } else if (r.status === 401) {
      onUnauthorized();
    } else {
      clearResults();
      setMsg('cfg-msg', humanError(r.status, r.body, '保存失败'), 'err');
    }
  }).catch(function () { clearResults(); setMsg('cfg-msg', networkError(), 'err'); })
    .finally(function () { setBusy(btn, false); });
}

function testLlm() {
  var btn = gid('btn-test');
  setBusy(btn, true);
  setMsg('test-result', '测试中…', '');
  api('/api/llm/test', { method: 'POST' }).then(function (r) {
    if (r.status === 200) setMsg('test-result', '连接成功：' + (r.body.model || '') + '（' + r.body.latency_ms + ' ms）', 'ok');
    else if (r.status === 401) onUnauthorized();
    else setMsg('test-result', humanError(r.status, r.body, '连接失败'), 'err');
  }).catch(function () { setMsg('test-result', networkError(), 'err'); })
    .finally(function () { setBusy(btn, false); });
}

function applyDefaults() {
  for (var i = 0; i < FIELD_KEYS.length; i++) {
    var key = FIELD_KEYS[i];
    var value = DEFAULTS[key];
    gid(FIELD_INPUT[key]).value = value === undefined ? '' : String(value);
  }
  gid('cfg-retry-0').value = String(DEFAULTS['retry.backoff_seconds'][0]);
  gid('cfg-retry-1').value = String(DEFAULTS['retry.backoff_seconds'][1]);
  gid('cfg-retry-2').value = String(DEFAULTS['retry.backoff_seconds'][2]);
  gid('cfg-translate-enabled').checked = !!DEFAULTS['translate.enabled'];
  gid('cfg-llm-api-key').value = '';
  setMsg('cfg-msg', '已回填内置默认值（尚未保存，点击「保存」写入）', 'warn');
}

// ---------- 素材（规格 C-8） ----------

function loadMaterials() {
  var btn = gid('btn-mats-refresh');
  setBusy(btn, true);
  api('/api/materials').then(function (r) {
    var body = gid('mats-body');
    while (body.firstChild) body.removeChild(body.firstChild);
    if (r.status === 200) {
      var mats = (r.body && r.body.materials) || [];
      if (mats.length === 0) { setMsg('mats-msg', '素材目录为空', ''); return; }
      setMsg('mats-msg', '', '');
      for (var i = 0; i < mats.length; i++) {
        var m = mats[i];
        var tr = el('tr');
        var tdName = el('td');
        var nameBtn = el('button', 'name-btn', m.name);
        nameBtn.type = 'button';
        nameBtn.addEventListener('click', openMaterial(m.name));
        tdName.appendChild(nameBtn);
        tr.appendChild(tdName);
        tr.appendChild(el('td', '', m.status || '—'));
        tr.appendChild(el('td', '', m.content_type || '—'));
        tr.appendChild(el('td', '', fmtCreated(m.created)));
        tr.appendChild(el('td', '', fmtBytes(m.bytes)));
        body.appendChild(tr);
      }
      matsLoaded = true;
    } else if (r.status === 401) {
      onUnauthorized();
    } else {
      setMsg('mats-msg', humanError(r.status, r.body, r.status === 404 ? '素材目录不存在' : '列表读取失败'), 'err');
    }
  }).catch(function () { setMsg('mats-msg', networkError(), 'err'); })
    .finally(function () { setBusy(btn, false); });
}

function openMaterial(name) {
  return function () {
    api('/api/materials/' + encodeURIComponent(name)).then(function (r) {
      if (r.status === 200) {
        gid('mat-detail').hidden = false;
        gid('mat-name').textContent = r.body.name || name;
        gid('mat-fm').textContent = r.body.frontmatter || '（无 frontmatter）';
        gid('mat-body').textContent = r.body.body_preview || '（无正文）';
      } else if (r.status === 401) {
        onUnauthorized();
      } else {
        setMsg('mats-msg', humanError(r.status, r.body, '详情读取失败'), 'err');
      }
    }).catch(function () { setMsg('mats-msg', networkError(), 'err'); });
  };
}

// ---------- 日志（规格 C-9） ----------

function loadLog(name) {
  var btns = gid('view-logs').querySelectorAll('button[data-log]');
  for (var i = 0; i < btns.length; i++) {
    btns[i].style.borderColor = btns[i].getAttribute('data-log') === name ? 'var(--accent)' : '';
  }
  api('/api/logs/' + name).then(function (r) {
    if (r.status === 200) {
      var lines = (r.body && r.body.lines) || [];
      gid('logs-out').textContent = lines.length > 0 ? lines.join('\n') : '（日志为空或文件不存在）';
      setMsg('logs-msg', '', '');
    } else if (r.status === 401) {
      onUnauthorized();
    } else {
      gid('logs-out').textContent = '';
      setMsg('logs-msg', humanError(r.status, r.body, '日志读取失败'), 'err');
    }
  }).catch(function () { gid('logs-out').textContent = ''; setMsg('logs-msg', networkError(), 'err'); });
}

// ---------- 装配（事件绑定与启动） ----------

function init() {
  gid('token-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var token = gid('token-input').value.trim();
    if (!token) { setMsg('token-msg', '请粘贴 token', 'warn'); return; }
    if (!lsSet(TOKEN_KEY, token)) {
      memoryToken = token;
      setMsg('token-msg', '浏览器存储不可用：token 仅本次页面会话内有效，刷新后需重新粘贴', 'warn');
    } else {
      setMsg('token-msg', '', '');
    }
    gid('token-input').value = '';
    probeAndEnter();
  });

  var tabBtns = gid('tabs').querySelectorAll('button[data-tab]');
  for (var i = 0; i < tabBtns.length; i++) {
    tabBtns[i].addEventListener('click', function (ev) { showTab(ev.currentTarget.getAttribute('data-tab')); });
  }

  gid('btn-refresh').addEventListener('click', function () { refreshStatus(); });
  gid('btn-ingest').addEventListener('click', triggerIngest);
  gid('btn-restart').addEventListener('click', onRestartClick);

  var autoOn = lsGet(AUTO_KEY) !== '0';
  var autoBox = gid('auto-refresh');
  autoBox.checked = autoOn;
  autoBox.addEventListener('change', function () { lsSet(AUTO_KEY, autoBox.checked ? '1' : '0'); });
  setInterval(function () {
    if (autoBox.checked && !restarting && gid('app').hidden === false && currentTab === 'overview') refreshStatus();
  }, REFRESH_MS);

  gid('cfg-form').addEventListener('submit', saveConfig);
  gid('cfg-form').addEventListener('input', function () { cfgDirty = true; });
  gid('btn-test').addEventListener('click', testLlm);
  gid('btn-defaults').addEventListener('click', function () { applyDefaults(); cfgDirty = true; });

  gid('btn-mats-refresh').addEventListener('click', function () { loadMaterials(); });
  gid('btn-mat-close').addEventListener('click', function () { gid('mat-detail').hidden = true; });

  var logBtns = gid('view-logs').querySelectorAll('button[data-log]');
  for (var j = 0; j < logBtns.length; j++) {
    logBtns[j].addEventListener('click', function (ev) { loadLog(ev.currentTarget.getAttribute('data-log')); });
  }

  if (currentToken()) probeAndEnter();
  else showTokenView('');
}

init();
</script>
</body>
</html>
`

"use strict";

const $ = (sel) => document.querySelector(sel);
const views = ["home", "post", "profile", "search"];

// ---------- local storage ----------
const store = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem("tr_" + key);
      return v ? JSON.parse(v) : fallback;
    } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem("tr_" + key, JSON.stringify(value)); } catch {}
  },
};

let fontSize = store.get("fontSize", 17);
function applyFont() {
  document.documentElement.style.setProperty("--reading-size", fontSize + "px");
  store.set("fontSize", fontSize);
}
$("#fontUp").addEventListener("click", () => { fontSize = Math.min(24, fontSize + 1); applyFont(); });
$("#fontDown").addEventListener("click", () => { fontSize = Math.max(14, fontSize - 1); applyFont(); });
applyFont();

// ---------- helpers ----------
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}
function fmtTime(ts) {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const base = sameDay
    ? d.toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString("zh-TW", { year: "numeric", month: "numeric", day: "numeric" }) +
      " " + d.toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" });
  return base;
}
function fmtNum(n) {
  if (n === null || n === undefined) return "";
  if (n >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, "") + " 萬";
  return String(n);
}
function imgProxy(url) {
  return "/api/img?u=" + encodeURIComponent(url);
}
function avatarHtml(post) {
  if (post.profile_pic) {
    return `<img class="avatar" src="${imgProxy(post.profile_pic)}" alt="" loading="lazy"
      onerror="this.outerHTML='<div class=\\'avatar-fallback\\'>${esc((post.username || "?")[0].toUpperCase())}</div>'">`;
  }
  return `<div class="avatar-fallback">${esc((post.username || "?")[0].toUpperCase())}</div>`;
}
function mediaHtml(post) {
  let html = "";
  if (post.video && post.video.url) {
    html += `<video controls preload="metadata" ${post.video.poster ? `poster="${imgProxy(post.video.poster)}"` : ""} src="${esc(post.video.url)}"></video>`;
  }
  for (const url of post.images || []) {
    html += `<img src="${imgProxy(url)}" alt="貼文圖片" loading="lazy"
      onerror="this.outerHTML='<div class=\\'imgplaceholder\\'>圖片載入失敗</div>'">`;
  }
  return html ? `<div class="postmedia">${html}</div>` : "";
}
function statsHtml(post) {
  const parts = [];
  if (post.like_count !== null && post.like_count !== undefined) parts.push(`❤ ${fmtNum(post.like_count)}`);
  if (post.reply_count !== null && post.reply_count !== undefined) parts.push(`留言 ${fmtNum(post.reply_count)}`);
  if (post.repost_count) parts.push(`轉發 ${fmtNum(post.repost_count)}`);
  return parts.length ? `<div class="stats">${parts.map((p) => `<span>${p}</span>`).join("")}</div>` : "";
}
function postHtml(post, opts = {}) {
  const authorLine = `
    <div class="posthead">
      ${avatarHtml(post)}
      <div>
        <div class="author"><a href="#/user/${esc(post.username)}">${esc(post.full_name || post.username)}</a></div>
        <div class="handle">@${esc(post.username)} · <span class="time">${fmtTime(post.taken_at)}</span></div>
      </div>
    </div>`;
  const openBtn = opts.linkToPost && post.url
    ? `<div class="actions"><a href="#/post/${encodeURIComponent(post.url)}">開啟閱讀</a></div>`
    : "";
  return `<article class="post">${authorLine}
    <p class="posttext">${esc(post.text)}</p>
    ${mediaHtml(post)}${statsHtml(post)}${openBtn}</article>`;
}

// ---------- view switching ----------
function showView(name) {
  for (const v of views) {
    $("#view-" + v).hidden = v !== name;
  }
  $("#errorBox").hidden = true;
  window.scrollTo(0, 0);
}
function showLoading(text) {
  $("#loadingText").textContent = text || "擷取中…";
  $("#loading").hidden = false;
  $("#errorBox").hidden = true;
}
function hideLoading() { $("#loading").hidden = true; }
function showError(msg) {
  hideLoading();
  const box = $("#errorBox");
  box.textContent = msg;
  box.hidden = false;
}
document.querySelectorAll("[data-back]").forEach((b) =>
  b.addEventListener("click", () => history.back())
);

// ---------- API ----------
async function api(path) {
  const resp = await fetch(path);
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || `請求失敗（HTTP ${resp.status}）`);
  return data;
}

// ---------- recent & favorites ----------
function addRecent(entry) {
  let list = store.get("recent", []);
  list = list.filter((e) => e.key !== entry.key);
  list.unshift(entry);
  store.set("recent", list.slice(0, 30));
}
function toggleFav(entry) {
  let list = store.get("favorites", []);
  const exists = list.some((e) => e.key === entry.key);
  list = exists ? list.filter((e) => e.key !== entry.key) : [entry, ...list];
  store.set("favorites", list.slice(0, 100));
  return !exists;
}
function isFav(key) {
  return store.get("favorites", []).some((e) => e.key === key);
}
function entryCard(e) {
  return `<a class="minicard" href="${e.href}">
    <div class="meta">${esc(e.meta)}</div>
    <div class="snippet">${esc(e.snippet)}</div></a>`;
}
function renderHomeLists() {
  const favs = store.get("favorites", []);
  const recent = store.get("recent", []);
  $("#favSection").hidden = favs.length === 0;
  $("#recentSection").hidden = recent.length === 0;
  $("#favList").innerHTML = favs.map(entryCard).join("");
  $("#recentList").innerHTML = recent.map(entryCard).join("");
}

// ---------- post view ----------
async function loadPost(url) {
  showView("post");
  $("#postContent").innerHTML = "";
  showLoading("擷取貼文與留言中，約需數秒…");
  try {
    const data = await api("/api/post?url=" + encodeURIComponent(url));
    hideLoading();
    renderPost(data);
    const p = data.post;
    addRecent({
      key: "post:" + p.code,
      href: "#/post/" + encodeURIComponent(p.url || url),
      meta: `@${p.username} · ❤ ${fmtNum(p.like_count)}`,
      snippet: p.text.slice(0, 120),
    });
  } catch (e) {
    showError(e.message);
  }
}
function renderPost(data) {
  const p = data.post;
  const favKey = "post:" + p.code;
  let html = postHtml(p);
  html += `<div class="actions">
    <button id="favBtn">${isFav(favKey) ? "★ 已收藏" : "☆ 收藏"}</button>
    ${p.url ? `<a href="${esc(p.url)}" target="_blank" rel="noopener">在 Threads 開啟</a>` : ""}
  </div>`;

  const total = data.replies_total;
  const fetched = data.replies_fetched;
  if (total !== null && total !== undefined && fetched <= total) {
    html += `<div class="replybanner">共 ${fmtNum(total)} 則留言，已擷取 ${fetched} 則${fetched < total ? "（Threads 未登入讀取上限，其餘留言需登入 Threads 才能看）" : ""}</div>`;
  } else if (total !== null && total !== undefined) {
    html += `<div class="replybanner">已擷取 ${fetched} 則留言（含巢狀回覆）</div>`;
  } else {
    html += `<div class="replybanner">已擷取 ${fetched} 則留言</div>`;
  }

  for (const thread of data.reply_threads) {
    html += `<div class="thread">${postHtml(thread.post)}`;
    if (thread.children.length) {
      html += `<div class="children">${thread.children.map((c) => postHtml(c)).join("")}</div>`;
    }
    const rootCount = thread.post.reply_count || 0;
    const shownChildren = thread.children.length;
    if (thread.post.url && rootCount > shownChildren) {
      html += `<button class="expandbtn" data-expand="${esc(thread.post.url)}">展開更多回覆（共 ${fmtNum(rootCount)} 則）</button><div class="children" data-expand-target hidden></div>`;
    }
    html += `</div>`;
  }
  if (!data.reply_threads.length) {
    html += `<p class="hint">目前沒有擷取到留言。</p>`;
  }
  $("#postContent").innerHTML = html;

  $("#favBtn").addEventListener("click", (ev) => {
    const nowFav = toggleFav({
      key: favKey,
      href: "#/post/" + encodeURIComponent(p.url || data.source_url),
      meta: `@${p.username} · ❤ ${fmtNum(p.like_count)}`,
      snippet: p.text.slice(0, 120),
    });
    ev.target.textContent = nowFav ? "★ 已收藏" : "☆ 收藏";
  });

  document.querySelectorAll("[data-expand]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const target = btn.nextElementSibling;
      btn.disabled = true;
      btn.textContent = "擷取回覆中…";
      try {
        const sub = await api("/api/post?url=" + encodeURIComponent(btn.dataset.expand));
        const inner = sub.reply_threads
          .map((t) => postHtml(t.post) + (t.children.length
            ? `<div class="children">${t.children.map((c) => postHtml(c)).join("")}</div>` : ""))
          .join("");
        target.innerHTML = inner || `<p class="hint">沒有更多回覆可擷取。</p>`;
        target.hidden = false;
        btn.hidden = true;
      } catch (e) {
        btn.disabled = false;
        btn.textContent = "展開失敗，點此重試";
      }
    });
  });
}

// ---------- profile view ----------
async function loadProfile(username) {
  showView("profile");
  $("#profileContent").innerHTML = "";
  showLoading(`擷取 @${username} 的貼文中…`);
  try {
    const data = await api("/api/profile?username=" + encodeURIComponent(username));
    hideLoading();
    renderProfile(data, username);
    addRecent({
      key: "user:" + username,
      href: "#/user/" + encodeURIComponent(username),
      meta: `@${username} · 粉絲 ${fmtNum(data.profile.follower_count)}`,
      snippet: data.profile.biography.slice(0, 120) || data.profile.full_name,
    });
  } catch (e) {
    showError(e.message);
  }
}
function renderProfile(data, username) {
  const pr = data.profile;
  let html = `<div class="profilehead">
    ${pr.profile_pic
      ? `<img class="avatar" src="${imgProxy(pr.profile_pic)}" alt="" onerror="this.outerHTML='<div class=\\'avatar-fallback\\'>${esc(username[0].toUpperCase())}</div>'">`
      : `<div class="avatar-fallback">${esc(username[0].toUpperCase())}</div>`}
    <div>
      <div class="author" style="font-size:20px">${esc(pr.full_name || username)}${pr.is_verified ? " ✓" : ""}</div>
      <div class="handle">@${esc(username)}</div>
      <div class="handle">粉絲 ${fmtNum(pr.follower_count)}${pr.following_count !== null && pr.following_count !== undefined ? ` · 追蹤中 ${fmtNum(pr.following_count)}` : ""}</div>
    </div></div>`;
  if (pr.biography) html += `<p class="bio">${esc(pr.biography)}</p>`;
  html += `<div class="actions"><a href="${esc(pr.url)}" target="_blank" rel="noopener">在 Threads 開啟</a></div>`;
  html += `<h2>近期貼文</h2><div id="profilePosts">`;
  html += data.posts.map((item) => postHtml(item.post, { linkToPost: true })).join("");
  html += `</div>`;
  if (data.next_cursor) {
    html += `<button class="loadmore" id="profileMore">載入更多貼文</button>`;
  }
  $("#profileContent").innerHTML = html;

  const moreBtn = $("#profileMore");
  if (moreBtn) {
    let cursor = data.next_cursor;
    moreBtn.addEventListener("click", async () => {
      moreBtn.disabled = true;
      moreBtn.textContent = "載入中…";
      try {
        const more = await api(`/api/profile?username=${encodeURIComponent(username)}&after=${encodeURIComponent(cursor)}`);
        $("#profilePosts").insertAdjacentHTML(
          "beforeend",
          more.posts.map((item) => postHtml(item.post, { linkToPost: true })).join("")
        );
        cursor = more.next_cursor;
        if (!cursor) {
          moreBtn.textContent = "已顯示未登入可讀的全部貼文";
        } else {
          moreBtn.disabled = false;
          moreBtn.textContent = "載入更多貼文";
        }
      } catch (e) {
        moreBtn.disabled = false;
        moreBtn.textContent = "載入失敗，點此重試";
      }
    });
  }
}

// ---------- search view ----------
async function loadSearch(q) {
  showView("search");
  $("#searchContent").innerHTML = "";
  showLoading(`搜尋「${q}」中…`);
  try {
    const data = await api("/api/search?q=" + encodeURIComponent(q));
    hideLoading();
    let html = `<h2 style="margin-top:0">「${esc(q)}」的搜尋結果（${data.count} 則）</h2>`;
    html += `<p class="hint">Threads 公開搜尋的第一批結果；點「開啟閱讀」看全文與留言。</p>`;
    html += data.posts.map((p) => postHtml(p, { linkToPost: true })).join("");
    if (!data.posts.length) html += `<p class="hint">沒有找到公開貼文，換個關鍵字試試。</p>`;
    $("#searchContent").innerHTML = html;
    addRecent({
      key: "search:" + q,
      href: "#/search/" + encodeURIComponent(q),
      meta: `搜尋 · ${data.count} 則結果`,
      snippet: q,
    });
  } catch (e) {
    showError(e.message);
  }
}

// ---------- routing ----------
function route() {
  const hash = location.hash || "#/";
  const postMatch = hash.match(/^#\/post\/(.+)$/);
  const userMatch = hash.match(/^#\/user\/(.+)$/);
  const searchMatch = hash.match(/^#\/search\/(.+)$/);
  if (postMatch) loadPost(decodeURIComponent(postMatch[1]));
  else if (userMatch) loadProfile(decodeURIComponent(userMatch[1]));
  else if (searchMatch) loadSearch(decodeURIComponent(searchMatch[1]));
  else {
    showView("home");
    renderHomeLists();
  }
}
window.addEventListener("hashchange", route);

$("#searchForm").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const raw = $("#searchInput").value.trim();
  if (!raw) return;
  if (/threads\.(com|net)\//.test(raw) && /\/post\/|\/t\//.test(raw)) {
    location.hash = "#/post/" + encodeURIComponent(raw);
  } else if (/^@?[A-Za-z0-9._]{1,30}$/.test(raw) && (raw.startsWith("@") || !/\s/.test(raw) && raw.length <= 30 && /[A-Za-z0-9]/.test(raw) && !/[\u4e00-\u9fff]/.test(raw))) {
    // Bare handle only when it looks like one; CJK text goes to search.
    location.hash = "#/user/" + encodeURIComponent(raw.replace(/^@/, ""));
  } else if (/threads\.(com|net)\/@([^/]+)\/?$/.test(raw)) {
    location.hash = "#/user/" + encodeURIComponent(raw.match(/@([^/]+)/)[1]);
  } else {
    location.hash = "#/search/" + encodeURIComponent(raw);
  }
});

// ---------- cold-start notice & PWA ----------
(async () => {
  const started = Date.now();
  const timer = setTimeout(() => { $("#wakeNote").hidden = false; }, 4000);
  try {
    await fetch("/api/health");
  } catch {}
  clearTimeout(timer);
  if (Date.now() - started > 4000) {
    $("#wakeNote").textContent = "伺服器已喚醒，可以開始讀了。";
    setTimeout(() => { $("#wakeNote").hidden = true; }, 3000);
  } else {
    $("#wakeNote").hidden = true;
  }
})();

let deferredInstall = null;
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredInstall = e;
  $("#installBtn").hidden = false;
});
$("#installBtn").addEventListener("click", async () => {
  if (!deferredInstall) return;
  deferredInstall.prompt();
  await deferredInstall.userChoice;
  deferredInstall = null;
  $("#installBtn").hidden = true;
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}

route();

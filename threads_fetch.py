"""Server-side fetching of public Threads content without any Threads account.

How it works (verified 2026-12-16):
- A plain HTTP GET with a real Chrome TLS fingerprint (curl_cffi impersonation)
  returns the full server-rendered page, whose <script data-sjs> JSON blobs
  contain the post/reply data. The login popup on threads.com is only a
  client-side overlay; the underlying public data is already in the page.
- Reply pagination and profile post lists are loaded through the page's own
  GraphQL operations (POST /api/graphql). The doc_id (queryID) and variables
  are read from the fetched page's preloader definitions at runtime, so the
  code survives Meta rotating doc_ids.
- Logged-out limits still apply: private accounts are invisible, and reply
  lists are capped by the server. Callers must surface fetched/total counts.
"""

import json
import re
import threading
import time
from urllib.parse import quote

from curl_cffi import requests as cffi_requests

BASE = "https://www.threads.com"
APP_ID = "238260118697367"
PAGE_HEADERS = {
    "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
}

_lock = threading.Lock()
_session = None
_last_request_at = 0.0
MIN_INTERVAL = 1.1  # seconds between upstream requests (be polite, avoid blocks)
_cache = {}
CACHE_TTL = 600


class FetchError(Exception):
    def __init__(self, message, status=502):
        super().__init__(message)
        self.message = message
        self.status = status


def _get_session():
    global _session
    if _session is None:
        _session = cffi_requests.Session(impersonate="chrome131")
    return _session


def _reset_session():
    global _session
    _session = cffi_requests.Session(impersonate="chrome131")


def _throttle():
    global _last_request_at
    wait = MIN_INTERVAL - (time.time() - _last_request_at)
    if wait > 0:
        time.sleep(wait)
    _last_request_at = time.time()


def _cache_get(key):
    hit = _cache.get(key)
    if hit and time.time() - hit[0] < CACHE_TTL:
        return hit[1]
    return None


def _cache_set(key, value):
    _cache[key] = (time.time(), value)
    if len(_cache) > 200:
        oldest = min(_cache.items(), key=lambda kv: kv[1][0])[0]
        del _cache[oldest]


def fetch_page(url):
    """GET a threads.com page; returns (status, html). Retries once fresh."""
    with _lock:
        _throttle()
        try:
            resp = _get_session().get(url, headers=PAGE_HEADERS, timeout=60)
        except Exception:
            _reset_session()
            _throttle()
            resp = _get_session().get(url, headers=PAGE_HEADERS, timeout=60)
        return resp.status_code, resp.text


def graphql(html, referer, friendly_name, variables, doc_id):
    lsd_match = re.search(r'"LSD",\[\],\{"token":"([^"]+)"', html)
    if not lsd_match:
        raise FetchError("無法取得 Threads 頁面權杖，請稍後再試。")
    lsd = lsd_match.group(1)
    data = {
        "doc_id": doc_id,
        "variables": json.dumps(variables),
        "lsd": lsd,
        "fb_api_req_friendly_name": friendly_name,
        "__comet_req": "29",
        "server_timestamps": "true",
    }
    headers = {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-FB-LSD": lsd,
        "X-IG-App-ID": APP_ID,
        "Referer": referer,
        "Origin": BASE,
        "Accept-Language": "zh-TW,zh;q=0.9",
    }
    with _lock:
        _throttle()
        resp = _get_session().post(BASE + "/api/graphql", data=data, headers=headers, timeout=60)
    if resp.status_code != 200:
        raise FetchError(f"Threads 資料請求失敗（HTTP {resp.status_code}），請稍後再試。")
    try:
        payload = resp.json()
    except Exception:
        raise FetchError("Threads 回傳的資料無法解析，請稍後再試。")
    if "data" not in payload:
        raise FetchError("Threads 未回傳資料，可能暫時限制未登入讀取，請稍後再試。")
    return payload


def extract_preloader(html, preloader_name):
    """Return (queryID, variables dict) for a Relay preloader in the page."""
    marker = f'"preloaderID":"{preloader_name}_'
    idx = html.find(marker)
    if idx < 0:
        return None, None
    seg = html[idx:]
    q = re.search(r'"queryID":"(\d+)"', seg)
    if not q:
        return None, None
    vstart = seg.index('"variables":') + len('"variables":')
    depth = 0
    for j in range(vstart, len(seg)):
        c = seg[j]
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return q.group(1), json.loads(seg[vstart:j + 1])
    return q.group(1), None


def iter_sjs_json(html):
    for sc in re.findall(r'<script[^>]*data-sjs[^>]*>(.*?)</script>', html, re.S):
        try:
            yield json.loads(sc)
        except Exception:
            continue


def _walk(obj):
    if isinstance(obj, dict):
        yield obj
        for v in obj.values():
            yield from _walk(v)
    elif isinstance(obj, list):
        for v in obj:
            yield from _walk(v)


def collect_posts(html):
    posts = {}
    for data in iter_sjs_json(html):
        for node in _walk(data):
            if (
                "caption" in node
                and "like_count" in node
                and isinstance(node.get("user"), dict)
                and node.get("pk")
            ):
                posts[node["pk"]] = node
    return posts


def collect_posts_from_json(payload):
    posts = {}
    for node in _walk(payload):
        if (
            "caption" in node
            and "like_count" in node
            and isinstance(node.get("user"), dict)
            and node.get("pk")
        ):
            posts[node["pk"]] = node
    return posts


def _image_url(media):
    cands = ((media or {}).get("image_versions2") or {}).get("candidates") or []
    if cands:
        return cands[0].get("url")
    return None


def normalize_post(p):
    user = p.get("user") or {}
    info = p.get("text_post_app_info") or {}
    images = []
    if p.get("carousel_media"):
        for item in p["carousel_media"]:
            url = _image_url(item)
            if url:
                images.append(url)
    else:
        url = _image_url(p)
        if url:
            images.append(url)
    video = None
    vids = p.get("video_versions") or []
    if vids:
        video = {"url": vids[0].get("url"), "poster": _image_url(p)}
    username = user.get("username") or ""
    code = p.get("code") or ""
    return {
        "pk": str(p.get("pk")),
        "code": code,
        "username": username,
        "full_name": user.get("full_name") or "",
        "profile_pic": user.get("profile_pic_url") or "",
        "text": (p.get("caption") or {}).get("text") or "",
        "taken_at": p.get("taken_at"),
        "like_count": p.get("like_count"),
        "reply_count": info.get("direct_reply_count"),
        "repost_count": info.get("repost_count"),
        "is_reply": bool(info.get("is_reply")),
        "reply_to": (info.get("reply_to_author") or {}).get("username"),
        "images": images,
        "video": video,
        "url": f"{BASE}/@{username}/post/{code}" if username and code else None,
    }


def parse_post_url(url):
    m = re.search(r"threads\.(?:com|net)/@([^/]+)/post/([^/?#]+)", url or "")
    if not m:
        m = re.search(r"threads\.(?:com|net)/t/([^/?#]+)", url or "")
        if m:
            return None, m.group(1)
        return None, None
    return m.group(1), m.group(2)


def fetch_post(url):
    username, code = parse_post_url(url)
    if not code:
        raise FetchError("這不是有效的 Threads 貼文連結，請貼上 threads.com/@帳號/post/編號 形式的連結。", 400)
    cache_key = f"post:{code}"
    cached = _cache_get(cache_key)
    if cached:
        return cached

    if username:
        page_url = f"{BASE}/@{username}/post/{code}"
    else:
        page_url = f"{BASE}/t/{code}"
    status, html = fetch_page(page_url)
    if status == 404:
        raise FetchError("找不到這篇貼文，可能已刪除，或帳號為私人帳號。", 404)
    if status != 200:
        raise FetchError(f"Threads 頁面讀取失敗（HTTP {status}），請稍後再試。")

    posts = collect_posts(html)
    main = None
    for p in posts.values():
        if p.get("code") == code:
            main = p
            break
    if main is None:
        # Possibly a private account or a restricted page; retry once fresh.
        _reset_session()
        status, html = fetch_page(page_url)
        posts = collect_posts(html)
        for p in posts.values():
            if p.get("code") == code:
                main = p
                break
    if main is None:
        raise FetchError("讀不到這篇貼文內容，可能是私人帳號、已刪除，或 Threads 暫時限制未登入讀取。", 404)

    main_norm = normalize_post(main)
    total_replies = main_norm.get("reply_count")

    # Replies: page's own downward GraphQL, TOP + RECENT union.
    threads_map = {}  # root pk -> {"post": norm, "children": [norm...]}
    order = []

    def add_thread(root_norm, children_norms):
        root_pk = root_norm["pk"]
        if root_pk not in threads_map:
            threads_map[root_pk] = {"post": root_norm, "children": []}
            order.append(root_pk)
        existing = {c["pk"] for c in threads_map[root_pk]["children"]}
        for c in children_norms:
            if c["pk"] not in existing and c["pk"] != root_pk:
                threads_map[root_pk]["children"].append(c)
                existing.add(c["pk"])

    doc_id, variables = extract_preloader(html, "adp_BarcelonaPostPageDownwardQueryRelayPreloader")
    if doc_id and variables:
        for sort_order in ("TOP", "RECENT"):
            try:
                vars_ = dict(variables)
                vars_["sortOrder"] = sort_order
                payload = graphql(html, page_url, "BarcelonaPostPageDownwardQuery", vars_, doc_id)
                edges = (
                    payload["data"]["media"]["text_post_app_info"]["direct_replies"]["edges"]
                )
                for edge in edges:
                    chain = [
                        normalize_post(pe["node"])
                        for pe in edge["node"].get("posts", {}).get("edges", [])
                    ]
                    chain = [c for c in chain if c["pk"] != main_norm["pk"]]
                    if chain:
                        add_thread(chain[0], chain[1:])
            except FetchError:
                continue
            except Exception:
                continue

    # Fallback / supplement: replies embedded in the initial HTML.
    if not threads_map:
        for p in posts.values():
            n = normalize_post(p)
            if n["is_reply"] and n["pk"] != main_norm["pk"]:
                add_thread(n, [])

    reply_threads = [threads_map[pk] for pk in order]
    fetched = sum(1 + len(t["children"]) for t in reply_threads)

    result = {
        "post": main_norm,
        "reply_threads": reply_threads,
        "replies_fetched": fetched,
        "replies_total": total_replies,
        "source_url": page_url,
    }
    _cache_set(cache_key, result)
    return result


def fetch_profile(username, after=None):
    username = (username or "").strip().lstrip("@")
    if not re.fullmatch(r"[A-Za-z0-9._]{1,30}", username):
        raise FetchError("帳號名稱格式不正確。", 400)
    cache_key = f"profile:{username}:{after or ''}"
    cached = _cache_get(cache_key)
    if cached:
        return cached

    page_url = f"{BASE}/@{username}"
    status, html = fetch_page(page_url)
    if status == 404:
        raise FetchError(f"找不到帳號 @{username}，可能不存在或已改名。", 404)
    if status != 200:
        raise FetchError(f"Threads 頁面讀取失敗（HTTP {status}），請稍後再試。")

    user = None
    for data in iter_sjs_json(html):
        for node in _walk(data):
            if node.get("username") == username and "follower_count" in node:
                user = node
                break
        if user:
            break
    if user is None:
        raise FetchError(f"讀不到 @{username} 的資料，可能是私人帳號，或 Threads 暫時限制未登入讀取。", 404)
    if user.get("is_private"):
        raise FetchError(f"@{username} 是私人帳號，未登入無法讀取其貼文。", 403)

    profile = {
        "username": username,
        "full_name": user.get("full_name") or "",
        "biography": user.get("biography") or "",
        "follower_count": user.get("follower_count"),
        "following_count": user.get("following_count"),
        "profile_pic": user.get("profile_pic_url") or "",
        "is_verified": bool(user.get("is_verified")),
        "url": page_url,
    }

    posts_out = []
    next_cursor = None
    doc_id, variables = extract_preloader(
        html, "adp_BarcelonaProfileThreadsTabDirectWWWQueryRelayPreloader"
    )
    if doc_id and variables:
        vars_ = dict(variables)
        vars_["first"] = 15
        if after:
            vars_["after"] = after
        payload = graphql(html, page_url, "BarcelonaProfileThreadsTabDirectWWWQuery", vars_, doc_id)
        media_data = payload.get("data", {}).get("mediaData", {})
        page_info = media_data.get("page_info") or {}
        if page_info.get("has_next_page"):
            next_cursor = page_info.get("end_cursor")
        for edge in media_data.get("edges", []):
            items = edge.get("node", {}).get("thread_items", [])
            chain = [normalize_post(it["post"]) for it in items if it.get("post")]
            if chain:
                posts_out.append({"post": chain[0], "thread_chain": chain[1:]})
    else:
        for p in collect_posts(html).values():
            n = normalize_post(p)
            if n["username"] == username:
                posts_out.append({"post": n, "thread_chain": []})
        posts_out.sort(key=lambda x: -(x["post"].get("taken_at") or 0))

    result = {"profile": profile, "posts": posts_out, "next_cursor": next_cursor}
    _cache_set(cache_key, result)
    return result


def fetch_search(query):
    query = (query or "").strip()
    if not query:
        raise FetchError("請輸入搜尋關鍵字。", 400)
    cache_key = f"search:{query}"
    cached = _cache_get(cache_key)
    if cached:
        return cached

    page_url = f"{BASE}/search?q={quote(query)}"
    status, html = fetch_page(page_url)
    if status != 200:
        raise FetchError(f"Threads 搜尋頁讀取失敗（HTTP {status}），請稍後再試。")
    posts = collect_posts(html)
    results = [normalize_post(p) for p in posts.values()]
    # Keep page order roughly by recency signal: sort by taken_at desc is
    # misleading for relevance search; keep discovery order instead.
    result = {"query": query, "posts": results, "count": len(results)}
    _cache_set(cache_key, result)
    return result


def fetch_image(url):
    """Proxy an Instagram CDN image so the PWA can display it reliably."""
    if not re.match(r"https://[a-z0-9.-]*(cdninstagram\.com|fbcdn\.net)/", url or ""):
        raise FetchError("不支援的圖片來源。", 400)
    with _lock:
        _throttle()
        resp = _get_session().get(
            url,
            headers={"Referer": BASE + "/", "Accept": "image/*"},
            timeout=30,
        )
    if resp.status_code != 200:
        raise FetchError("圖片讀取失敗。", 502)
    return resp.content, resp.headers.get("Content-Type", "image/jpeg")

# Threads 乾淨閱讀器

不用註冊 Threads 帳號，在乾淨版面讀公開 Threads 貼文與留言的獨立網頁 app（PWA，可加到手機主畫面）。

## 功能

- 貼上 Threads 貼文連結 → 貼文全文、作者、時間、按讚/留言數、留言對話串（標明實際擷取則數）
- 輸入 @帳號 → 帳號簡介與近期貼文，可載入更多、點入閱讀
- 關鍵字搜尋 → Threads 公開搜尋結果
- 字體大小可調、圖片與影片顯示、收藏與最近閱讀（瀏覽器 localStorage）
- PWA：可「加到主畫面」當手機 app 用

## 原理

伺服器端以瀏覽器等級的 HTTP 請求讀取 Threads 公開頁面內嵌的資料，並透過頁面自身的 GraphQL 操作載入留言與貼文列表；不登入任何帳號。threads.com 網頁版的登入視窗只是介面覆蓋層，公開資料本來就在頁面中。

限制：私人帳號與已刪除貼文讀不到；Threads 對未登入讀取有留言數量上限，留言多的貼文無法保證抓齊，介面會標明實際擷取則數。

## 本機執行

```sh
pip install -r requirements.txt
python app.py
# 開 http://localhost:8000
```

## 部署（Render）

repo 內含 `render.yaml`，Render 選 New → Blueprint → 連接此 repo 即可（Free 方案）。健康檢查路徑 `/api/health`。Free 方案閒置會休眠，首次開啟約需 50 秒。

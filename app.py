import os
import time

from flask import Flask, Response, jsonify, request, send_from_directory

import threads_fetch
from threads_fetch import FetchError

app = Flask(__name__, static_folder="static", static_url_path="")
STARTED_AT = time.time()


@app.get("/api/health")
def health():
    return jsonify(
        {
            "status": "ok",
            "service": "threads-reader",
            "uptimeSec": int(time.time() - STARTED_AT),
        }
    )


@app.get("/api/post")
def api_post():
    url = request.args.get("url", "")
    try:
        return jsonify(threads_fetch.fetch_post(url))
    except FetchError as e:
        return jsonify({"error": e.message}), e.status


@app.get("/api/profile")
def api_profile():
    username = request.args.get("username", "")
    after = request.args.get("after") or None
    try:
        return jsonify(threads_fetch.fetch_profile(username, after))
    except FetchError as e:
        return jsonify({"error": e.message}), e.status


@app.get("/api/search")
def api_search():
    q = request.args.get("q", "")
    try:
        return jsonify(threads_fetch.fetch_search(q))
    except FetchError as e:
        return jsonify({"error": e.message}), e.status


@app.get("/api/img")
def api_img():
    url = request.args.get("u", "")
    try:
        content, content_type = threads_fetch.fetch_image(url)
    except FetchError as e:
        return jsonify({"error": e.message}), e.status
    resp = Response(content, content_type=content_type)
    resp.headers["Cache-Control"] = "public, max-age=86400"
    return resp


@app.get("/")
def index():
    return send_from_directory("static", "index.html")


@app.get("/<path:path>")
def static_files(path):
    if path.startswith("api/"):
        return jsonify({"error": "找不到這個 API。"}), 404
    return send_from_directory("static", path)


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8000"))
    app.run(host="0.0.0.0", port=port)

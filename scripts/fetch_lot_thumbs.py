#!/usr/bin/env python3
"""
Скачивает превью-фото (thumb) для всех лотов CoinArchives из data/euAuctionSales.json
в assets/lots/ca-<LotID>.jpg и прописывает поле "thumb" в JSON.
Не удаляет и не изменяет остальные записи (в том числе 260 лотов из пользовательской выгрузки).
"""

from concurrent.futures import ThreadPoolExecutor, as_completed
import json
import os
import re
import ssl
import sys
import time
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
from fetch_eu_auctions import QUERIES, HEADERS

DB_PATH = os.path.join(ROOT, "data", "euAuctionSales.json")
LOTS_DIR = os.path.join(ROOT, "assets", "lots")


def make_ssl_ctx():
    return ssl.create_default_context()


def download_one(lot_id, thumb_url):
    out_path = os.path.join(LOTS_DIR, f"ca-{lot_id}.jpg")
    if os.path.exists(out_path) and os.path.getsize(out_path) > 500:
        return lot_id, "cached", os.path.getsize(out_path)
    try:
        req = urllib.request.Request(thumb_url, headers={
            **HEADERS,
            "Referer": "https://www.coinarchives.com/",
        })
        with urllib.request.urlopen(req, timeout=15, context=make_ssl_ctx()) as r:
            data = r.read()
        if len(data) < 500 or not data[:3] == b"\xff\xd8\xff":
            return lot_id, "invalid", len(data)
        with open(out_path, "wb") as f:
            f.write(data)
        return lot_id, "ok", len(data)
    except Exception as e:
        return lot_id, f"err:{e}", 0


def main():
    os.makedirs(LOTS_DIR, exist_ok=True)
    with open(DB_PATH, "r", encoding="utf-8") as f:
        records = json.load(f)

    target_ids = set()
    for r in records:
        u = r.get("url") or ""
        m = re.search(r"LotID=(\d+)", u)
        if m:
            target_ids.add(m.group(1))
    print(f"Total records in DB: {len(records)} | CoinArchives LotIDs to fetch: {len(target_ids)}")

    thumb_map = {}
    ctx = make_ssl_ctx()
    for q in QUERIES:
        if len(thumb_map) >= len(target_ids):
            break
        url = f"https://www.coinarchives.com/w/results.php?search={urllib.parse.quote_plus(q)}&s=0&upcoming=0&results=100"
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=15, context=ctx) as r:
                page = r.read().decode("utf-8", errors="replace")
        except Exception as e:
            print(f"WARN query '{q}': {e}")
            continue
        for m in re.finditer(r'<tr id="(\d+)"[^>]*>([\s\S]*?)</tr>', page):
            lid, body = m.group(1), m.group(2)
            if lid in target_ids and lid not in thumb_map:
                img_m = re.search(r"<img[^>]+src='(https://media\.coinarchives\.com/[^']+)'", body)
                if img_m:
                    thumb_map[lid] = img_m.group(1)
        time.sleep(0.15)

    print(f"Found thumb URLs: {len(thumb_map)} / {len(target_ids)}")

    ok_cnt = 0
    cached_cnt = 0
    err_cnt = 0
    total_bytes = 0
    downloaded_ids = set()

    with ThreadPoolExecutor(max_workers=8) as ex:
        futs = [ex.submit(download_one, lid, turl) for lid, turl in thumb_map.items()]
        for fut in as_completed(futs):
            lid, status, sz = fut.result()
            if status == "ok":
                ok_cnt += 1
                total_bytes += sz
                downloaded_ids.add(lid)
            elif status == "cached":
                cached_cnt += 1
                total_bytes += sz
                downloaded_ids.add(lid)
            else:
                err_cnt += 1
                if err_cnt <= 5:
                    print(f"  FAIL {lid}: {status}")

    linked = 0
    for r in records:
        m = re.search(r"LotID=(\d+)", r.get("url") or "")
        if m and m.group(1) in downloaded_ids:
            r["thumb"] = f"assets/lots/ca-{m.group(1)}.jpg"
            linked += 1

    with open(DB_PATH, "w", encoding="utf-8") as f:
        json.dump(records, f, ensure_ascii=False, indent=2)
        f.write("\n")

    print(f"\n=== Thumbnails Summary ===")
    print(f"Downloaded: {ok_cnt} | Cached: {cached_cnt} | Errors: {err_cnt}")
    print(f"Linked in euAuctionSales.json: {linked} / {len(records)}")
    print(f"Total size of downloaded thumbs: {total_bytes / (1024 * 1024):.2f} MB")


if __name__ == "__main__":
    sys.exit(main())

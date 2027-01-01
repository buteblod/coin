#!/usr/bin/env python3
"""
Обновляет data/liveRates.json и data/bsdmRates.json из официальных источников:
- Мир: XAU/USD (gold-api.com), курсы USD->EUR/RUB/BYN (open.er-api.com + currency-api)
- РФ: USD/RUB и учётная цена золота ₽/г (ЦБ РФ: cbr-xml-daily.ru + cbr.ru/scripts/xml_metall.asp)
- РБ: USD/BYN (НБРБ: api.nbrb.by/exrates/rates/431) и скупка золота (bsdm.by/prejskurant/)

При сбое любого источника сохраняется предыдущее валидное значение из существующих JSON-файлов.
Используется только стандартная библиотека Python 3.
"""

from datetime import datetime, timedelta, timezone
import json
import os
import re
import ssl
import sys
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LIVE_RATES_PATH = os.path.join(ROOT, "data", "liveRates.json")
BSDM_RATES_PATH = os.path.join(ROOT, "data", "bsdmRates.json")

BSDM_URL = "https://bsdm.by/prejskurant/"
CBR_METALL_PAGE = "https://www.cbr.ru/hd_base/metall/metall_base_new/"
HEADERS = {
    "User-Agent": "Mozilla/5.0 (compatible; GoldCoinsCatalogBot/1.0; +https://github.com/buteblod/coin)",
    "Accept": "*/*",
}
TIMEOUT = 15


def make_ssl_ctx():
    ctx = ssl.create_default_context()
    return ctx


def fetch_text(url, timeout=TIMEOUT, encoding="utf-8"):
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=timeout, context=make_ssl_ctx()) as resp:
        raw = resp.read()
    try:
        return raw.decode(encoding)
    except UnicodeDecodeError:
        return raw.decode("utf-8", errors="replace")


def fetch_json(url, timeout=TIMEOUT):
    text = fetch_text(url, timeout=timeout, encoding="utf-8")
    return json.loads(text)


def load_json_safe(path, default):
    if not os.path.exists(path):
        return default
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


def parse_number(val):
    if val is None:
        return None
    s = re.sub(r"<[^>]+>", "", str(val))
    s = s.replace("&nbsp;", "").replace("\u00a0", "").replace(" ", "").replace(",", ".").strip()
    try:
        num = float(s)
        return num if num > 0 else None
    except ValueError:
        return None


def parse_bsdm_html(html):
    gold_900 = None
    gold_pure = None
    tables = re.findall(r"<table[^>]*>[\s\S]*?</table>", html, flags=re.IGNORECASE)
    for t in tables:
        if gold_900 is None and re.search(r"Золото\s+в\s+изделиях\s+и\s+ломе", t, flags=re.IGNORECASE) and "900" in t:
            rows = re.findall(r"<tr[^>]*>[\s\S]*?</tr>", t, flags=re.IGNORECASE)
            for i in range(len(rows) - 1):
                if re.search(r"Золото\s+в\s+изделиях\s+и\s+ломе", rows[i], flags=re.IGNORECASE):
                    header_cells = [
                        re.sub(r"<[^>]+>", " ", c).strip()
                        for c in re.findall(r"<t[dh][^>]*>[\s\S]*?</t[dh]>", rows[i], flags=re.IGNORECASE)
                    ]
                    price_cells = [
                        re.sub(r"<[^>]+>", " ", c).strip()
                        for c in re.findall(r"<t[dh][^>]*>[\s\S]*?</t[dh]>", rows[i + 1], flags=re.IGNORECASE)
                    ]
                    idx_900 = next((idx for idx, c in enumerate(header_cells) if re.search(r"\b900\b", c)), -1)
                    offset = len(header_cells) - len(price_cells)
                    p_idx = idx_900 - offset
                    if idx_900 >= 0 and 0 <= p_idx < len(price_cells):
                        gold_900 = parse_number(price_cells[p_idx])
        if gold_pure is None and re.search(r"Цена\s+за\s+1\s+грамм\s+металла\s+в\s+чистоте", t, flags=re.IGNORECASE):
            rows = re.findall(r"<tr[^>]*>[\s\S]*?</tr>", t, flags=re.IGNORECASE)
            for r in rows:
                if re.search(r"Цена\s+за\s+1\s+грамм\s+металла\s+в\s+чистоте", r, flags=re.IGNORECASE):
                    cells = [
                        re.sub(r"<[^>]+>", " ", c).strip()
                        for c in re.findall(r"<t[dh][^>]*>[\s\S]*?</t[dh]>", r, flags=re.IGNORECASE)
                    ]
                    if len(cells) >= 2:
                        gold_pure = parse_number(cells[1])
    if gold_900 and not gold_pure:
        gold_pure = round(gold_900 / 0.9, 2)
    return gold_900, gold_pure


def main():
    now_utc = datetime.now(timezone.utc)
    now_minsk = now_utc + timedelta(hours=3)

    prev_live = load_json_safe(LIVE_RATES_PATH, {})
    prev_bsdm = load_json_safe(BSDM_RATES_PATH, {})

    prev_rates = prev_live.get("rates") if isinstance(prev_live.get("rates"), dict) else {}
    rates = {
        "RUB": prev_rates.get("RUB", 85.0),
        "EUR": prev_rates.get("EUR", 0.92),
        "BYN": prev_rates.get("BYN", 3.15),
        "XAU_USD": prev_rates.get("XAU_USD", 3050.0),
    }

    prev_cbr = prev_live.get("cbr") if isinstance(prev_live.get("cbr"), dict) else {}
    cbr = {
        "usdRub": prev_cbr.get("usdRub"),
        "goldPerGramRub": prev_cbr.get("goldPerGramRub"),
        "asOf": prev_cbr.get("asOf"),
        "source": CBR_METALL_PAGE,
    }

    prev_nbrb = prev_live.get("nbrb") if isinstance(prev_live.get("nbrb"), dict) else {}
    nbrb = {
        "usdByn": prev_nbrb.get("usdByn"),
        "asOf": prev_nbrb.get("asOf"),
        "source": "https://api.nbrb.by/exrates/rates/431",
    }

    bsdm_in_live = prev_live.get("bsdm") if isinstance(prev_live.get("bsdm"), dict) else {}
    bsdm = {
        "gold900PerGramByn": bsdm_in_live.get("gold900PerGramByn") or prev_bsdm.get("gold900PerGramByn", 316.98),
        "goldPurePerGramByn": bsdm_in_live.get("goldPurePerGramByn") or prev_bsdm.get("goldPurePerGramByn", 352.20),
        "asOf": bsdm_in_live.get("asOf") or prev_bsdm.get("asOf", "2026-12-31"),
        "source": BSDM_URL,
    }

    status = {}

    # 1) Мировой спот золота (XAU/USD)
    try:
        gold = fetch_json("https://api.gold-api.com/price/XAU")
        price = float(gold.get("price", 0))
        if price > 1000:
            rates["XAU_USD"] = round(price, 2)
            status["gold_world"] = f"OK ({rates['XAU_USD']} USD/oz)"
        else:
            raise ValueError(f"Unexpected price: {price}")
    except Exception as e:
        status["gold_world"] = f"FALLBACK ({e})"

    # 2) Мировые курсы валют (open.er-api.com -> резерв currency-api)
    got_fx = False
    try:
        fx = fetch_json("https://open.er-api.com/v6/latest/USD")
        fx_rates = fx.get("rates") or {}
        if fx_rates.get("EUR"):
            rates["EUR"] = round(float(fx_rates["EUR"]), 4)
        if fx_rates.get("RUB"):
            rates["RUB"] = round(float(fx_rates["RUB"]), 4)
        if fx_rates.get("BYN"):
            rates["BYN"] = round(float(fx_rates["BYN"]), 4)
        got_fx = bool(fx_rates.get("EUR"))
        status["fx_world"] = f"OK (EUR={rates['EUR']})"
    except Exception as e:
        status["fx_world"] = f"WARN ({e})"

    if not got_fx or status["gold_world"].startswith("FALLBACK"):
        try:
            backup = fetch_json("https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json")
            usd = backup.get("usd") or {}
            if not got_fx:
                if usd.get("eur"):
                    rates["EUR"] = round(float(usd["eur"]), 4)
                if usd.get("rub"):
                    rates["RUB"] = round(float(usd["rub"]), 4)
                if usd.get("byn"):
                    rates["BYN"] = round(float(usd["byn"]), 4)
                status["fx_world"] = f"OK via backup (EUR={rates['EUR']})"
            if status["gold_world"].startswith("FALLBACK") and usd.get("xau"):
                xau = float(usd["xau"])
                if xau > 0:
                    rates["XAU_USD"] = round(1.0 / xau, 2)
                    status["gold_world"] = f"OK via backup ({rates['XAU_USD']} USD/oz)"
        except Exception as e:
            status["backup_currency_api"] = f"FAIL ({e})"

    # 3) Официальный курс НБРБ (USD/BYN)
    try:
        nb = fetch_json("https://api.nbrb.by/exrates/rates/431")
        rate = float(nb.get("Cur_OfficialRate", 0))
        scale = float(nb.get("Cur_Scale", 1)) or 1.0
        if rate > 0:
            usd_byn = round(rate / scale, 4)
            rates["BYN"] = usd_byn
            nbrb["usdByn"] = usd_byn
            nbrb["asOf"] = str(nb.get("Date", ""))[:10] or now_minsk.strftime("%Y-%m-%d")
            status["nbrb_usd"] = f"OK ({usd_byn} BYN, {nbrb['asOf']})"
        else:
            raise ValueError(f"Invalid rate: {rate}")
    except Exception as e:
        status["nbrb_usd"] = f"FALLBACK ({e})"

    # 4) Официальный курс ЦБ РФ (USD/RUB)
    got_cbr_usd = False
    try:
        cb = fetch_json("https://www.cbr-xml-daily.ru/daily_json.js")
        val = float((cb.get("Valute") or {}).get("USD", {}).get("Value", 0))
        nom = float((cb.get("Valute") or {}).get("USD", {}).get("Nominal", 1)) or 1.0
        if val > 0:
            usd_rub = round(val / nom, 4)
            rates["RUB"] = usd_rub
            cbr["usdRub"] = usd_rub
            got_cbr_usd = True
            status["cbr_usd"] = f"OK ({usd_rub} RUB)"
    except Exception as e:
        status["cbr_usd"] = f"WARN daily_json ({e})"

    if not got_cbr_usd:
        try:
            xml_text = fetch_text("https://www.cbr.ru/scripts/XML_daily.asp", encoding="windows-1251")
            root = ET.fromstring(xml_text)
            for valute in root.findall("Valute"):
                char_code = valute.findtext("CharCode", "").strip()
                if char_code == "USD":
                    val = parse_number(valute.findtext("Value"))
                    nom = parse_number(valute.findtext("Nominal")) or 1.0
                    if val:
                        usd_rub = round(val / nom, 4)
                        rates["RUB"] = usd_rub
                        cbr["usdRub"] = usd_rub
                        got_cbr_usd = True
                        status["cbr_usd"] = f"OK XML_daily ({usd_rub} RUB)"
                        break
        except Exception as e:
            status["cbr_usd"] = f"FALLBACK ({e})"

    # 5) Официальная учётная цена золота ЦБ РФ (₽/г чистого золота)
    try:
        d2 = now_minsk.strftime("%d/%m/%Y")
        d1 = (now_minsk - timedelta(days=14)).strftime("%d/%m/%Y")
        url = f"https://www.cbr.ru/scripts/xml_metall.asp?date_req1={d1}&date_req2={d2}"
        xml_text = fetch_text(url, encoding="windows-1251")
        root = ET.fromstring(xml_text)
        gold_records = []
        for rec in root.findall("Record"):
            if rec.attrib.get("Code") == "1":
                dt_str = rec.attrib.get("Date", "").strip()
                buy = parse_number(rec.findtext("Buy"))
                sell = parse_number(rec.findtext("Sell"))
                price_g = buy or sell
                if dt_str and price_g:
                    dt_obj = datetime.strptime(dt_str, "%d.%m.%Y")
                    gold_records.append((dt_obj, round(price_g, 2)))
        if gold_records:
            gold_records.sort(key=lambda x: x[0])
            last_dt, last_price = gold_records[-1]
            cbr["goldPerGramRub"] = last_price
            cbr["asOf"] = last_dt.strftime("%Y-%m-%d")
            status["cbr_gold"] = f"OK ({last_price} RUB/g, {cbr['asOf']})"
        else:
            raise ValueError("No Code=1 records in xml_metall.asp")
    except Exception as e:
        status["cbr_gold"] = f"FALLBACK ({e})"

    # 6) Скупка золота РБ (bsdm.by/prejskurant/)
    bsdm_ok = False
    for label, target in [
        ("direct", BSDM_URL),
        ("allorigins", f"https://api.allorigins.win/raw?url={urllib.parse.quote(BSDM_URL, safe='')}"),
    ]:
        try:
            html = fetch_text(target, timeout=TIMEOUT, encoding="utf-8")
            g900, gpure = parse_bsdm_html(html)
            if g900:
                bsdm["gold900PerGramByn"] = round(g900, 2)
                bsdm["goldPurePerGramByn"] = round(gpure, 2)
                bsdm["asOf"] = now_minsk.strftime("%Y-%m-%d")
                bsdm_ok = True
                status["bsdm"] = f"OK via {label} (900={bsdm['gold900PerGramByn']}, pure={bsdm['goldPurePerGramByn']})"
                break
        except Exception as e:
            status[f"bsdm_{label}"] = f"WARN ({e})"
    if not bsdm_ok:
        status["bsdm"] = f"FALLBACK (kept 900={bsdm['gold900PerGramByn']}, asOf={bsdm['asOf']})"

    payload = {
        "updatedAt": now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "updatedAtMinsk": now_minsk.strftime("%Y-%m-%d %H:%M MSK+0"),
        "rates": rates,
        "cbr": cbr,
        "nbrb": nbrb,
        "bsdm": bsdm,
        "sources": status,
    }

    os.makedirs(os.path.dirname(LIVE_RATES_PATH), exist_ok=True)
    with open(LIVE_RATES_PATH, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
        f.write("\n")

    # Синхронизируем снимок bsdmRates.json для обратной совместимости
    bsdm_snapshot = {
        "source": BSDM_URL,
        "asOf": bsdm["asOf"],
        "currency": "BYN",
        "gold900PerGramByn": bsdm["gold900PerGramByn"],
        "goldPurePerGramByn": bsdm["goldPurePerGramByn"],
    }
    with open(BSDM_RATES_PATH, "w", encoding="utf-8") as f:
        json.dump(bsdm_snapshot, f, ensure_ascii=False, indent=2)
        f.write("\n")

    print("=== Rates update summary ===")
    print(f"Updated (Minsk): {payload['updatedAtMinsk']}")
    for k, v in status.items():
        print(f"  {k}: {v}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

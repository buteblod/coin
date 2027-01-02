#!/usr/bin/env python3
"""
Вытягивает реальные закрытые проходы с ценами из публичного архива CoinArchives
(coinarchives.com/w/results.php) для:
- 15 рублей 1897 (2 буквы / 3 буквы)
- 7,5 рублей 1897
- Червонца (10 рублей «Сеятель» 1923–1982)

Строго по таблице аукционных домов:
- EU Tier 1 (weight 1.0): Sincona, Künker, MDC Monaco, Gadoury, Palombo, WAG, Numismatik Lanz
- EU Tier 2 (weight 1.0): Michał Niemczyk, Numisbalt, Katz, Pegasus, Macho & Chlapovič,
  Emporium Hamburg, Wójcicki, Numismarket, GNDM
- US/JP Tier 1 (отдельная метрика region='US/JP'): Heritage Auctions, Stack's Bowers,
  The New York Sale, Goldberg, японские аукционы (Ginza, Taisei, Auction World)
- Blacklist / остальные: полностью исключаются.

Сохраняет результат в data/euAuctionSales.json с точным priceUsd (по курсам data/liveRates.json + open.er-api.com).
"""

from collections import Counter
from datetime import datetime
import html as html_lib
import json
import os
import re
import ssl
import sys
import time
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_PATH = os.path.join(ROOT, "data", "euAuctionSales.json")
LIVE_RATES_PATH = os.path.join(ROOT, "data", "liveRates.json")

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept-Language": "en-US,en;q=0.9",
}

QUERIES = [
    # 15 roubles 1897
    "15 roubles 1897",
    "15 rubles 1897",
    "15 rubel 1897",
    "15 rubli 1897",
    # 7.5 roubles 1897
    "7.5 roubles 1897",
    "7.5 rubles 1897",
    "7.5 rubel 1897",
    "7,5 rubel 1897",
    "7,5 rubli 1897",
    "7 1/2 roubles 1897",
    # Chervonets 10 roubles 1923, 1975-1982
    "chervonets",
    "tscherwonez",
    "tchervonets",
    "10 roubles 1923",
    "10 rubles 1923",
    "10 rubel 1923",
    "10 roubles 1975",
    "10 roubles 1976",
    "10 roubles 1977",
    "10 roubles 1978",
    "10 roubles 1979",
    "10 roubles 1980",
    "10 roubles 1981",
    "10 roubles 1982",
    "10 rubel 1975",
    "10 rubel 1976",
    "10 rubel 1977",
    "10 rubel 1978",
    "10 rubel 1979",
    "10 rubel 1980",
    "10 rubel 1981",
    "10 rubel 1982",
    # Nikolai II 10 roubles 1898-1911
    *[f"10 roubles {y}" for y in (1898, 1899, 1900, 1901, 1902, 1903, 1904, 1906, 1909, 1910, 1911)],
    *[f"10 rubles {y}" for y in (1898, 1899, 1900, 1901, 1902, 1903, 1904, 1906, 1909, 1910, 1911)],
    *[f"10 rubel {y}" for y in (1898, 1899, 1900, 1901, 1902, 1903, 1904, 1906, 1909, 1910, 1911)],
    # Nikolai II 5 roubles 1897-1911
    *[f"5 roubles {y}" for y in (1897, 1898, 1899, 1900, 1901, 1902, 1903, 1904, 1906, 1907, 1909, 1910, 1911)],
    *[f"5 rubles {y}" for y in (1897, 1898, 1899, 1900, 1901, 1902, 1903, 1904, 1906, 1907, 1909, 1910, 1911)],
    *[f"5 rubel {y}" for y in (1897, 1898, 1899, 1900, 1901, 1902, 1903, 1904, 1906, 1907, 1909, 1910, 1911)],
]

BLACKLIST_PATTERNS = [
    r"\baurora\b", r"аврора", r"\balexander\b", r"александр",
    r"\bantikvariat\b", r"\bviolity\b", r"\bnoonans\b",
]

# Exact/substring classification: returns (region, tier, commissionPct, canonical_house)
TIER1_EU = [
    (r"\bsincona\b", "SINCONA AG", 20.0),
    (r"\bk[uü]nker\b|\bkuenker\b", "Künker", 20.0),
    (r"\bmdc\b|monnaies de collection", "MDC Monaco", 20.0),
    (r"\bgadoury\b", "Gadoury", 20.0),
    (r"\bpalombo\b", "Palombo", 20.0),
    (r"\bwag\b|westf[aä]lische", "WAG", 20.0),
    (r"numismatik lanz|\blanz\b", "Numismatik Lanz", 20.0),
]

TIER2_EU = [
    (r"niemczyk", "Michał Niemczyk", 20.0),
    (r"\bnumisbalt\b", "Numisbalt", 20.0),
    (r"\bkatz\b", "Katz", 18.0),
    (r"\bpegasus\b", "Pegasus", 20.0),
    (r"macho\s*&\s*chlapovi|\bmacho\b", "Macho & Chlapovič", 20.0),
    (r"emporium hamburg", "Emporium Hamburg", 20.0),
    (r"w[oó]jcicki", "Wójcicki", 20.0),
    (r"\bnumismarket\b", "Numismarket", 20.0),
    (r"\bgndm\b|damian marciniak", "GNDM", 20.0),
]

TIER1_US_JP = [
    (r"\bheritage\b", "Heritage Auctions", 20.0),
    (r"stack'?s\s*bowers|ponterio", "Stack's Bowers", 20.0),
    (r"new york sale", "The New York Sale", 20.0),
    (r"\bgoldberg\b", "Goldberg", 20.0),
    (r"\bginza\b|\btaisei\b|auction world", "Japan Auctions", 16.5),
]

EXCLUDE_TEXT_PATTERNS = [
    r"\blot of\s+\d",
    r"\b\d+\s*(?:pcs|pieces|coins|ex\.|exemplare)\b",
    r"\bset of\b",
    r"\b(?:copy|replica|reproduction|fantasy|fake|forgery|counterfeit|electrotype|restrike\s+199\d|modern\s+restrike)\b",
    r"\bmedal\b|\bmedallion\b|\btoken\b|\bjeton\b",
]


def make_ssl_ctx():
    return ssl.create_default_context()


def fetch_fx_to_usd():
    # Fallback approximate rates if live fetch fails
    rates = {
        "USD": 1.0,
        "EUR": 0.9459,
        "CHF": 0.90,
        "PLN": 4.05,
        "GBP": 0.79,
        "JPY": 156.0,
        "RUB": 83.0,
        "BYN": 3.03,
    }
    try:
        req = urllib.request.Request("https://open.er-api.com/v6/latest/USD", headers=HEADERS)
        with urllib.request.urlopen(req, timeout=10, context=make_ssl_ctx()) as r:
            data = json.loads(r.read().decode("utf-8"))
        for k, v in (data.get("rates") or {}).items():
            if k in rates and v and float(v) > 0:
                rates[k] = float(v)
    except Exception as e:
        print(f"WARN: FX live fetch failed ({e}), trying local liveRates.json")
        if os.path.exists(LIVE_RATES_PATH):
            try:
                with open(LIVE_RATES_PATH, "r", encoding="utf-8") as f:
                    lr = json.load(f).get("rates") or {}
                for k in ("EUR", "RUB", "BYN"):
                    if lr.get(k):
                        rates[k] = float(lr[k])
            except Exception:
                pass
    return rates


def classify_house(house_raw):
    low = house_raw.lower()
    for pat in BLACKLIST_PATTERNS:
        if re.search(pat, low):
            return None
    # Note: generic "Antykwariat Numizmatyczny" without "Niemczyk" is excluded to stay strict
    for pat, canon, comm in TIER1_EU:
        if re.search(pat, low):
            return ("EU", "EU Tier 1", comm, canon)
    for pat, canon, comm in TIER2_EU:
        if re.search(pat, low):
            return ("EU", "EU Tier 2", comm, canon)
    for pat, canon, comm in TIER1_US_JP:
        if re.search(pat, low):
            return ("US/JP", "US/JP Tier 1", comm, canon)
    return None


def parse_date(date_str):
    clean = re.sub(r"<[^>]+>", "", date_str or "").replace("&nbsp;", " ").strip()
    clean = re.sub(r"\s+", " ", clean)
    for fmt in ("%d %b %Y", "%d %B %Y", "%Y-%m-%d"):
        try:
            return datetime.strptime(clean, fmt).strftime("%Y-%m-%d")
        except ValueError:
            pass
    return None


def parse_price(price_str):
    clean = re.sub(r"<[^>]+>", " ", price_str or "").replace("&nbsp;", " ").strip()
    clean = re.sub(r"\s+", " ", clean)
    if re.search(r"upcoming|unsold|withdrawn|passed|not sold", clean, re.I):
        return None, None
    m = re.search(r"([0-9][0-9,\.]*)\s*(EUR|CHF|USD|GBP|PLN|JPY)", clean, re.I)
    if not m:
        m = re.search(r"(EUR|CHF|USD|GBP|PLN|JPY)\s*([0-9][0-9,\.]*)", clean, re.I)
        if not m:
            return None, None
        curr, num_s = m.group(1).upper(), m.group(2)
    else:
        num_s, curr = m.group(1), m.group(2).upper()
    num_s = num_s.replace(",", "")
    try:
        val = float(num_s)
        if val <= 50:
            return None, None
        if val == int(val):
            val = int(val)
        return val, curr
    except ValueError:
        return None, None


def extract_grade(text):
    grader = ""
    grade = ""
    condition = ""

    m_slab = re.search(
        r"\b(NGC|PCGS|ICG|ANACS)\s+(PF|PR|MS|AU|XF|EF|VF|F|VG)?\s*(\d{2}(?:\s*\+)?(?:\s*(?:ULTRA CAMEO|UCAM|UC|DEEP CAMEO|DCAM|CAMEO|CAM|PL|DPL|DETAILS|DETAIL))?)",
        text,
        re.I,
    )
    if m_slab:
        grader = m_slab.group(1).upper()
        prefix = (m_slab.group(2) or "").upper()
        if prefix == "PR":
            prefix = "PF"
        if prefix == "EF":
            prefix = "XF"
        rest = re.sub(r"\s+", " ", (m_slab.group(3) or "").upper()).strip()
        rest = rest.replace("ULTRA CAMEO", "UCAM").replace("DEEP CAMEO", "DCAM")
        grade = f"{prefix}{rest}".strip()
        if prefix == "PF":
            condition = "Proof"
        elif prefix == "MS":
            condition = "UNC"
        elif prefix in ("AU", "XF", "VF"):
            condition = prefix
    else:
        m_plain = re.search(r"\b(PF|PR|MS)\s*[-]?\s*(\d{2})\b", text, re.I)
        if m_plain:
            prefix = "PF" if m_plain.group(1).upper() == "PR" else m_plain.group(1).upper()
            grade = f"{prefix}{m_plain.group(2)}"
            condition = "Proof" if prefix == "PF" else "UNC"
        elif re.search(r"\b(?:Proof|PP|Polierte Platte)\b", text, re.I):
            condition = "Proof"
        elif re.search(r"\b(?:UNC|Uncirculated|FDC|Stempelglanz|Brilliant UNC|BU)\b", text, re.I):
            condition = "UNC"
        elif re.search(r"\b(?:AU|About Uncirculated|AU/UNC|Vorz[uü]glich-Stempelglanz|f\.\s*Stgl)\b", text, re.I):
            condition = "AU"
        elif re.search(r"\b(?:XF|EF|Extremely Fine|Vorz[uü]glich|Superbe|SUP|SPL)\b", text, re.I):
            condition = "XF"
        elif re.search(r"\b(?:VF|Very Fine|Sehr sch[oö]n|TTB|BB)\b", text, re.I):
            condition = "VF"

    return grader, grade, condition


def detect_coin_id(text):
    low = text.lower()
    # Must be Russian / Soviet / RSFSR gold coin
    if not re.search(r"russia|russie|russland|rosja|ussr|rspsr|rsfsr|udssr|urss|soviet|nikol|nicolas|nicholas|mikołaj|червонец|chervon|tscherwon|tchervon", low):
        return None
    for pat in EXCLUDE_TEXT_PATTERNS:
        if re.search(pat, low):
            return None

    # 15 Roubles 1897
    if re.search(r"\b15\s*(?:roubles?|rubles?|rubel|rubli|rub\.?|р\.?)\b", low) and re.search(r"\b1897\b", low):
        # 2 letters (narrow/rare R) vs 3+ letters (common)
        is_2 = bool(re.search(
            r"y\.?\s*65\.1\b|y\s*#\s*65\.1\b|bitkin\s*1\b|b\.\s*1\b|bit\.?\s*1\b|"
            r"\b(?:two|2|deux|zwei|dwie)\s+letters?\b|\b2\s+букв|"
            r"wide\s+rim|breiter\s+rand|последни[ея]\s+дв[еа]|"
            r"two\s+last\s+letters|deux\s+derni[eè]res\s+lettres|zwei\s+letzten\s+buchstaben",
            low,
        ))
        is_3 = bool(re.search(
            r"y\.?\s*65\.2\b|y\s*#\s*65\.2\b|bitkin\s*2\b|b\.\s*2\b|bit\.?\s*2\b|"
            r"\b(?:three|3|four|4|trois|quatre|drei|vier|trzy|cztery)\s+letters?\b|\b3\s+букв|"
            r"narrow\s+rim|schmaler\s+rand|"
            r"three\s+last\s+letters|four\s+last\s+letters|trois\s+derni[eè]res\s+lettres|quatre\s+derni[eè]res\s+lettres|drei\s+letzten\s+buchstaben|vier\s+letzten\s+buchstaben",
            low,
        ))
        if is_2 and not is_3:
            return "nikolai-15r-1897-ag-2"
        if is_3 and not is_2:
            return "nikolai-15r-1897-ag-3"
        return "UNATTR:nikolai-15r-1897"

    # 7.5 Roubles 1897
    if re.search(r"(?:\b7[.,]5|\b7\s+1/2)\s*(?:roubles?|rubles?|rubel|rubli|rub\.?)\b", low) and re.search(r"\b1897\b", low):
        return "nikolai-7_5r-1897-ag"

    # Chervonets / 10 Roubles 1923, 1975-1982
    is_cherv = bool(re.search(
        r"chervon|tscherwon|tchervon|sower|sämann|semeur|siewca|"
        r"(?:(?<![\d.,])10\s*(?:roubles?|rubles?|rubel|rubli)\b.*\b(?:1923|197[5-9]|198[0-2])\b)|"
        r"(?:\b(?:1923|197[5-9]|198[0-2])\b.*(?<![\d.,])10\s*(?:roubles?|rubles?|rubel|rubli)\b)",
        low,
    ))
    if is_cherv:
        m_yr = re.search(r"\b(1923|197[5-9]|198[0-2])\b", low)
        if not m_yr:
            return None
        yr = m_yr.group(1)
        if yr == "1923":
            return "chervonets-1923-pl"
        if yr == "1975":
            return "chervonets-1975"
        if yr == "1976":
            return "chervonets-1976"
        if yr == "1978":
            return "chervonets-1978-mmd"
        if yr == "1979":
            return "chervonets-1979-mmd"

        has_lmd = bool(re.search(r"\blmd\b|лмд|leningrad", low))
        has_mmd = bool(re.search(r"\bmmd\b|ммд|moscow|moskau|moscou", low))
        if has_lmd and not has_mmd:
            return f"chervonets-{yr}-lmd"
        if has_mmd and not has_lmd:
            return f"chervonets-{yr}-mmd"
        return f"UNATTR:chervonets-{yr}"

    # Nikolai II 10 Roubles (1898-1911)
    if re.search(r"(?<![\d.,])10\s*(?:roubles?|rubles?|rubel|rubli|rub\.?)\b", low):
        m_yr10 = re.search(r"\b(189[89]|190[0-469]|191[01])\b", low)
        if m_yr10:
            # Exclude 15 / 7.5 / 25 / 37.5 roubles
            yr = m_yr10.group(1)
            unambig10 = {
                "1898": "nikolai-10r-1898-ag",
                "1900": "nikolai-10r-1900-fz",
                "1902": "nikolai-10r-1902-ar",
                "1903": "nikolai-10r-1903-ar",
                "1904": "nikolai-10r-1904-ar",
                "1906": "nikolai-10r-1906-ar",
                "1909": "nikolai-10r-1909-eb",
                "1910": "nikolai-10r-1910-eb",
                "1911": "nikolai-10r-1911-eb",
            }
            if yr in unambig10:
                return unambig10[yr]
            has_ag = bool(re.search(r"\bаг\b|\(\s*аг\s*\)|\bag\b|\(\s*ag\s*\)", low))
            has_eb = bool(re.search(r"\bэб\b|\(\s*эб\s*\)|\beb\b|\(\s*eb\s*\)", low))
            has_fz = bool(re.search(r"\bфз\b|\(\s*фз\s*\)|\bfz\b|\(\s*fz\s*\)", low))
            has_ar = bool(re.search(r"\bар\b|\(\s*ар\s*\)|\bar\b|\(\s*ar\s*\)", low))
            if yr == "1899":
                hits = [("ag", has_ag), ("eb", has_eb), ("fz", has_fz)]
                matched = [k for k, v in hits if v]
                if len(matched) == 1:
                    return f"nikolai-10r-1899-{matched[0]}"
                return "UNATTR:nikolai-10r-1899"
            if yr == "1901":
                hits = [("fz", has_fz), ("ar", has_ar)]
                matched = [k for k, v in hits if v]
                if len(matched) == 1:
                    return f"nikolai-10r-1901-{matched[0]}"
                return "UNATTR:nikolai-10r-1901"

    # Nikolai II 5 Roubles (1897-1911)
    if (
        re.search(r"(?<![\d.,/])5\s*(?:roubles?|rubles?|rubel|rubli|rub\.?)\b", low)
        and not re.search(r"\b(?:15|25|37[.,]5|7[.,]5)\s*(?:roubles?|rubles?|rubel|rubli|rub\.?)\b", low)
    ):
        m_yr5 = re.search(r"\b(189[789]|190[0-4679]|191[01])\b", low)
        if m_yr5:
            yr = m_yr5.group(1)
            unambig5 = {
                "1900": "nikolai-5r-1900-fz",
                "1902": "nikolai-5r-1902-ar",
                "1903": "nikolai-5r-1903-ar",
                "1904": "nikolai-5r-1904-ar",
                "1906": "nikolai-5r-1906-eb",
                "1907": "nikolai-5r-1907-eb",
                "1909": "nikolai-5r-1909-eb",
                "1910": "nikolai-5r-1910-eb",
                "1911": "nikolai-5r-1911-eb",
            }
            if yr in unambig5:
                return unambig5[yr]
            is_smooth = bool(re.search(r"plain\s+edge|smooth\s+edge|no\s+edge|without\s+mintmark|гладкий\s+гурт", low))
            is_180 = bool(re.search(r"180\s*°|180\s*deg|coin\s+alignment|соосность", low))
            if yr == "1897":
                return "nikolai-5r-1897-none" if is_smooth else "nikolai-5r-1897-ag"
            if yr == "1898":
                if is_smooth:
                    return "nikolai-5r-1898-smooth"
                if is_180:
                    return "nikolai-5r-1898-ag-180"
                return "nikolai-5r-1898-ag"
            has_eb = bool(re.search(r"\bэб\b|\(\s*эб\s*\)|\beb\b|\(\s*eb\s*\)", low))
            has_fz = bool(re.search(r"\bфз\b|\(\s*фз\s*\)|\bfz\b|\(\s*fz\s*\)", low))
            has_ar = bool(re.search(r"\bар\b|\(\s*ар\s*\)|\bar\b|\(\s*ar\s*\)", low))
            if yr == "1899":
                hits = [("eb", has_eb), ("fz", has_fz)]
                matched = [k for k, v in hits if v]
                if len(matched) == 1:
                    return f"nikolai-5r-1899-{matched[0]}"
                return "UNATTR:nikolai-5r-1899"
            if yr == "1901":
                hits = [("fz", has_fz), ("ar", has_ar)]
                matched = [k for k, v in hits if v]
                if len(matched) == 1:
                    return f"nikolai-5r-1901-{matched[0]}"
                return "UNATTR:nikolai-5r-1901"

    return None


def main():
    fx_rates = fetch_fx_to_usd()
    print("FX rates (per 1 USD):", {k: round(fx_rates[k], 4) for k in ("EUR", "CHF", "PLN", "GBP", "JPY")})

    seen_ids = set()
    records = []
    unattributed = Counter()
    excluded_houses = Counter()
    house_counts = Counter()
    tier_counts = Counter()
    coin_counts = Counter()

    ctx = make_ssl_ctx()
    for q in QUERIES:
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
            if lid in seen_ids:
                continue
            seen_ids.add(lid)

            title_m = re.search(r'<div class="auctiontitle">([\s\S]*?)</div>', body)
            text_m = re.search(r'<span class="lottext">([\s\S]*?)</span>', body)
            date_m = re.search(r'<nobr>([\s\S]*?)</nobr>', body)
            price_m = re.search(r'<td class="price"[^>]*>([\s\S]*?)</td>', body)
            href_m = re.search(r"href='(lotviewer\.php\?[^']+)'", body)
            if not (title_m and text_m and price_m):
                continue

            title = html_lib.unescape(re.sub(r"<[^>]+>", "", title_m.group(1))).strip()
            lot_text = html_lib.unescape(re.sub(r"<[^>]+>", " ", text_m.group(1)))
            lot_text = re.sub(r"\s+", " ", lot_text).strip()
            date_iso = parse_date(date_m.group(1) if date_m else "")
            orig_price, orig_curr = parse_price(price_m.group(1))
            if not date_iso or not orig_price or not orig_curr:
                continue

            house_raw = title.split(" - ")[0].strip()
            classified = classify_house(house_raw)
            if not classified:
                excluded_houses[house_raw] += 1
                continue

            coin_id = detect_coin_id(lot_text)
            if not coin_id:
                continue
            if coin_id.startswith("UNATTR:"):
                unattributed[coin_id[7:]] += 1
                continue

            region, tier, comm_pct, canon_house = classified
            lot_num_m = re.search(r",\s*Lot\s+([A-Za-z0-9\-]+)", title, re.I)
            lot_num = lot_num_m.group(1) if lot_num_m else ""
            auction_label = re.sub(r",\s*Lot\s+[A-Za-z0-9\-]+\s*$", "", title, flags=re.I).strip()
            if auction_label.startswith(house_raw):
                auction_label = f"{canon_house}{auction_label[len(house_raw):]}"
            lot_url = f"https://www.coinarchives.com/w/{html_lib.unescape(href_m.group(1))}" if href_m else ""

            rate_per_usd = fx_rates.get(orig_curr, 1.0)
            price_usd = round(float(orig_price) / rate_per_usd)
            grader, grade, condition = extract_grade(lot_text)

            rec = {
                "coinId": coin_id,
                "date": date_iso,
                "priceUsd": price_usd,
                "origPrice": orig_price,
                "origCurrency": orig_curr,
                "commissionPct": comm_pct,
                "condition": condition,
                "grade": grade,
                "grader": grader,
                "auctionHouse": canon_house,
                "auction": auction_label,
                "lot": lot_num,
                "url": lot_url,
                "tier": tier,
                "region": region,
                "note": lot_text[:180],
            }
            records.append(rec)
            house_counts[f"{canon_house} ({tier})"] += 1
            tier_counts[tier] += 1
            coin_counts[coin_id] += 1

        time.sleep(0.25)

    records.sort(key=lambda x: x["date"], reverse=True)

    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(records, f, ensure_ascii=False, indent=2)
        f.write("\n")

    print(f"\n=== CoinArchives Filtered Import Summary ===")
    print(f"Total unique lots scanned: {len(seen_ids)}")
    print(f"Matched & saved lots: {len(records)}")
    print(f"By tier: {dict(tier_counts)}")
    print(f"\nBy coin ({len(coin_counts)} / 48 catalog coins):")
    for cid, cnt in sorted(coin_counts.items()):
        eu_cnt = sum(1 for r in records if r["coinId"] == cid and r["region"] == "EU")
        us_cnt = sum(1 for r in records if r["coinId"] == cid and r["region"] == "US/JP")
        print(f"  {cid:26s} total={cnt:3d} (EU={eu_cnt:3d}, US/JP={us_cnt:2d})")
    print(f"\nBy auction house:")
    for h, cnt in house_counts.most_common():
        print(f"  {cnt:3d}  {h}")
    if unattributed:
        print(f"\nUnattributed (skipped, no variety/mintmark in title): {dict(unattributed)}")
    print(f"\nTop 10 excluded (non-whitelisted / blacklisted) houses:")
    for h, cnt in excluded_houses.most_common(10):
        print(f"  {cnt:3d}  {h}")


if __name__ == "__main__":
    sys.exit(main())

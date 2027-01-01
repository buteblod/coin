// Cloudflare Pages Function: проксирует и парсит актуальные цены скупки золота с https://bsdm.by/prejskurant/
export async function onRequestGet() {
  const sourceUrl = 'https://bsdm.by/prejskurant/';
  try {
    const res = await fetch(sourceUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; GoldCoinsCatalog/1.0)',
        'Accept': 'text/html',
      },
    });
    if (!res.ok) {
      return new Response(JSON.stringify({ error: `Upstream HTTP ${res.status}` }), {
        status: 502,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' },
      });
    }
    const html = await res.text();
    const parsed = parseBsdmHtml(html);
    if (!parsed.gold900PerGramByn) {
      return new Response(JSON.stringify({ error: 'Could not parse 900 gold price' }), {
        status: 502,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' },
      });
    }
    return new Response(JSON.stringify({
      ...parsed,
      asOf: new Date().toISOString().slice(0, 10),
      source: sourceUrl,
    }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=3600',
      },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err.message || err) }), {
      status: 502,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' },
    });
  }
}

function parseNum(str) {
  if (!str) return null;
  const cleaned = String(str).replace(/<[^>]+>/g, '').replace(/&nbsp;/g, '').replace(/\s+/g, '').replace(',', '.');
  const num = parseFloat(cleaned);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function parseBsdmHtml(html) {
  let gold900PerGramByn = null;
  let goldPurePerGramByn = null;

  // Таблица 0: Золото в изделиях и ломе (строка с пробами, следующая строка с ценами)
  const tables = html.match(/<table[^>]*>[\s\S]*?<\/table>/gi) || [];
  for (const t of tables) {
    if (!gold900PerGramByn && /Золото\s+в\s+изделиях\s+и\s+ломе/i.test(t) && /900/.test(t)) {
      const rows = t.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || [];
      for (let i = 0; i < rows.length - 1; i++) {
        if (/Золото\s+в\s+изделиях\s+и\s+ломе/i.test(rows[i])) {
          const headerCells = (rows[i].match(/<t[dh][^>]*>[\s\S]*?<\/t[dh]>/gi) || []).map((c) => c.replace(/<[^>]+>/g, ' ').trim());
          const priceCells = (rows[i + 1].match(/<t[dh][^>]*>[\s\S]*?<\/t[dh]>/gi) || []).map((c) => c.replace(/<[^>]+>/g, ' ').trim());
          const idx900 = headerCells.findIndex((c) => /\b900\b/.test(c));
          // В строке цен на 2 ячейки меньше (rowspan для № и Наименование)
          const offset = headerCells.length - priceCells.length;
          const pIdx = idx900 - offset;
          if (idx900 >= 0 && pIdx >= 0 && pIdx < priceCells.length) {
            gold900PerGramByn = parseNum(priceCells[pIdx]);
          }
        }
      }
    }
    if (!goldPurePerGramByn && /Цена\s+за\s+1\s+грамм\s+металла\s+в\s+чистоте/i.test(t)) {
      const rows = t.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || [];
      for (const r of rows) {
        if (/Цена\s+за\s+1\s+грамм\s+металла\s+в\s+чистоте/i.test(r)) {
          const cells = (r.match(/<t[dh][^>]*>[\s\S]*?<\/t[dh]>/gi) || []).map((c) => c.replace(/<[^>]+>/g, ' ').trim());
          if (cells.length >= 2) goldPurePerGramByn = parseNum(cells[1]);
        }
      }
    }
  }

  return { gold900PerGramByn, goldPurePerGramByn };
}

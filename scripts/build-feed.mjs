import fs from "fs";
import path from "path";

const SOURCES = {
  global: {
    json: [],
    rss: [
      "https://feeds.bbci.co.uk/news/world/rss.xml",
      "https://news.google.com/rss/headlines/section/topic/WORLD?hl=en-NG&gl=NG&ceid=NG:en"
    ]
  },
  africa: {
    json: [],
    rss: [
      "https://feeds.bbci.co.uk/news/world/africa/rss.xml",
      "https://news.google.com/rss/search?q=Africa+economy+OR+policy+OR+security&hl=en-NG&gl=NG&ceid=NG:en"
    ]
  },
  nigeria: {
    json: [
      "https://raw.githubusercontent.com/tennittes/diploman-policing-intel/main/data/live-ticker-feed.json"
    ],
    rss: []
  },
  states: {
    json: [],
    rss: [
      "https://news.google.com/rss/search?q=Nigeria+state+governor+OR+Lagos+OR+Kano+OR+Rivers+OR+Abuja&hl=en-NG&gl=NG&ceid=NG:en"
    ]
  },
  sports: {
    json: [],
    rss: [
      "https://feeds.bbci.co.uk/sport/football/rss.xml",
      "https://news.google.com/rss/headlines/section/topic/SPORTS?hl=en-NG&gl=NG&ceid=NG:en"
    ]
  }
};

function isDormantPolicingItem(item) {
  const text = typeof item === "string" ? item : String(item?.text || item?.headline || "");
  const status = String(item?.clearanceStatus || item?.controlRating || "").toUpperCase();
  if (["PROACTIVE_CONTAINMENT", "BASIC CONTROL", "DORMANT", "BASELINE"].includes(status)) return true;
  if (/UNDER REGISTERED BASELINE TELEMETRY|NO QUALIFYING REPORT|BASIC CONTROL/i.test(text)) return true;
  const match = text.match(/\bSPS\s*:\s*([0-9]+(?:\.[0-9]+)?)/i);
  if (match && parseFloat(match[1]) <= 4.0) return true;
  return false;
}

function decodeXmlEntities(str) {
  return String(str || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractTag(block, tagName) {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, "i");
  const match = block.match(re);
  return match ? decodeXmlEntities(match[1]) : "";
}

function extractImageFromRssItem(block) {
  const mediaMatch = block.match(/<media:(?:content|thumbnail)[^>]+url=["']([^"']+)["']/i);
  if (mediaMatch) return mediaMatch[1];
  const enclosureMatch = block.match(/<enclosure[^>]+url=["']([^"']+)["']/i);
  if (enclosureMatch) return enclosureMatch[1];
  return "";
}

function parseRssXml(xml) {
  const items = [];
  const blocks = xml.match(/<(?:item|entry)(?:\s[^>]*)?>[\s\S]*?<\/(?:item|entry)>/gi) || [];

  for (const block of blocks) {
    const title = extractTag(block, "title");
    if (!title) continue;

    let link = extractTag(block, "link");
    if (!link) {
      const hrefMatch = block.match(/<link[^>]+href=["']([^"']+)["']/i);
      if (hrefMatch) link = hrefMatch[1];
    }

    const pubDate = extractTag(block, "pubDate") || extractTag(block, "updated") || "";
    const icon = extractImageFromRssItem(block);

    items.push({
      text: title,
      url: link,
      icon,
      date: pubDate
    });
  }
  return items;
}

function extractJsonEntries(payload) {
  if (Array.isArray(payload)) return payload;
  return payload?.items || payload?.ticker || payload?.headlines || payload?.articles || [];
}

function dedupeItems(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const key = String(item.text || "").toLowerCase().trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

async function fetchWithTimeout(url, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": "DiplomanTickerBot/1.0 (+https://www.diplomantimes.com)" }
    });
  } finally {
    clearTimeout(timer);
  }
}

async function buildStack(stackKey, config) {
  const collected = [];

  for (const url of config.json || []) {
    try {
      const res = await fetchWithTimeout(`${url}${url.includes("?") ? "&" : "?"}t=${Date.now()}`);
      if (!res.ok) continue;
      const data = await res.json();
      for (const entry of extractJsonEntries(data)) {
        if (!entry) continue;
        if (stackKey === "nigeria" && isDormantPolicingItem(entry)) continue;
        const text = typeof entry === "string" ? entry : (entry.text || entry.headline || entry.title || "");
        if (!String(text).trim()) continue;
        collected.push({
          text: String(text).trim(),
          url: typeof entry === "object" ? (entry.url || "") : "",
          icon: typeof entry === "object" ? (entry.icon || entry.image || "") : "",
          date: typeof entry === "object" ? (entry.date || "") : ""
        });
      }
    } catch (err) {
      console.warn(`[${stackKey}:json] failed ${url}: ${err.message}`);
    }
  }

  for (const url of config.rss || []) {
    try {
      const res = await fetchWithTimeout(url);
      if (!res.ok) continue;
      const xml = await res.text();
      collected.push(...parseRssXml(xml));
    } catch (err) {
      console.warn(`[${stackKey}:rss] failed ${url}: ${err.message}`);
    }
  }

  return dedupeItems(collected).slice(0, 20);
}

async function main() {
  const stacks = {};
  for (const [key, config] of Object.entries(SOURCES)) {
    stacks[key] = await buildStack(key, config);
  }

  const outDir = path.join(process.cwd(), "data");
  fs.mkdirSync(outDir, { recursive: true });

  const payload = {
    updatedAt: new Date().toISOString(),
    stacks
  };

  fs.writeFileSync(path.join(outDir, "social-ticker-feed.json"), JSON.stringify(payload, null, 2));
  console.log(
    "Wrote data/social-ticker-feed.json",
    Object.fromEntries(Object.entries(stacks).map(([k, v]) => [k, v.length]))
  );
}

main();

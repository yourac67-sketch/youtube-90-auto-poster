const TARGET = Number(process.env.TARGET_SUBSCRIBERS || 90);
const CHANNEL_URL = process.env.YOUTUBE_CHANNEL_URL;
const MAKE_WEBHOOK_URL = process.env.MAKE_WEBHOOK_URL;
const VIDEO_URL = process.env.VIDEO_URL;
const VIDEO_TITLE = process.env.VIDEO_TITLE || "登録者90人記念！";
const VIDEO_DESCRIPTION = process.env.VIDEO_DESCRIPTION || "チャンネル登録者90人達成記念動画！";
const VIDEO_TAGS = (process.env.VIDEO_TAGS || "").split(",").map(x => x.trim()).filter(Boolean);
const REDIS_URL = process.env.UPSTASH_REDIS_REST_URL;
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;
const STATE_KEY = process.env.STATE_KEY || "youtube:auto-poster:90:dispatched";

function required(name, value) {
  if (!value) throw new Error(`環境変数 ${name} が設定されていません`);
}

function parseCountText(text) {
  if (!text) return null;
  const normalized = text.replace(/,/g, "").replace(/\\s/g, "").toLowerCase();

  const en = normalized.match(/([\\d.]+)(k|m|b)(?:subscribers|登録者)?/);
  if (en) {
    let n = Number(en[1]);
    if (en[2] === "k") n *= 1_000;
    if (en[2] === "m") n *= 1_000_000;
    if (en[2] === "b") n *= 1_000_000_000;
    if (Number.isFinite(n)) return Math.floor(n);
  }

  const jp = normalized.match(/([\\d.]+)(万|億)?人?/);
  if (jp) {
    let n = Number(jp[1]);
    if (jp[2] === "万") n *= 10_000;
    if (jp[2] === "億") n *= 100_000_000;
    if (Number.isFinite(n)) return Math.floor(n);
  }

  const digits = normalized.match(/(\\d+)/);
  return digits ? Number(digits[1]) : null;
}

function extractSubscriberCount(html) {
  const patterns = [
    /"subscriberCountText"\\s*:\\s*\\{\\s*"simpleText"\\s*:\\s*"([^"]+)"/,
    /"subscriberCountText"\\s*:\\s*\\{\\s*"runs"\\s*:\\s*\\[\\s*\\{\\s*"text"\\s*:\\s*"([^"]+)"/,
    /"subscriberCountText"\\s*:\\s*"([^"]+)"/
  ];

  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match?.[1]) {
      const count = parseCountText(match[1]);
      if (count !== null) return { count, label: match[1] };
    }
  }

  const fallback = html.match(/(?:登録者数|subscribers)[^0-9]{0,30}([\\d,.]+)\\s*(万|億|K|M)?/i);
  if (fallback) {
    const count = parseCountText(`${fallback[1]}${fallback[2] || ""}`);
    if (count !== null) return { count, label: fallback[0] };
  }

  throw new Error("チャンネルページから登録者数を読み取れませんでした。チャンネルURLまたはYouTube側のページ構造を確認してください。");
}

async function fetchSubscribers() {
  const response = await fetch(CHANNEL_URL, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36",
      "Accept-Language": "ja,en-US;q=0.9,en;q=0.8"
    },
    signal: AbortSignal.timeout(20000)
  });

  if (!response.ok) throw new Error(`YouTubeページ取得失敗: HTTP ${response.status}`);
  const html = await response.text();
  return extractSubscriberCount(html);
}

async function redis(command, ...args) {
  const url = `${REDIS_URL.replace(/\\/$/, "")}/${[command, ...args].map(encodeURIComponent).join("/")}`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${REDIS_TOKEN}` },
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error(`状態ストア接続失敗: HTTP ${response.status}`);
  const data = await response.json();
  if (data.error) throw new Error(data.error);
  return data.result;
}

async function main() {
  required("YOUTUBE_CHANNEL_URL", CHANNEL_URL);
  required("MAKE_WEBHOOK_URL", MAKE_WEBHOOK_URL);
  required("VIDEO_URL", VIDEO_URL);
  required("UPSTASH_REDIS_REST_URL", REDIS_URL);
  required("UPSTASH_REDIS_REST_TOKEN", REDIS_TOKEN);

  const alreadyDispatched = await redis("GET", STATE_KEY);
  if (alreadyDispatched) {
    console.log("投稿イベントはすでに送信済みです:", alreadyDispatched);
    return;
  }

  const { count, label } = await fetchSubscribers();
  console.log(`登録者数: ${count} (${label}) / 目標: ${TARGET}`);

  if (count < TARGET) {
    console.log("目標未到達。次回の確認を待ちます。");
    return;
  }

  const lockKey = `${STATE_KEY}:lock`;
  const lock = await redis("SET", lockKey, "locked", "NX", "EX", "900");
  if (lock !== "OK") {
    console.log("別の実行が処理中です。");
    return;
  }

  try {
    const eventId = `subscribers-${TARGET}`;
    const payload = {
      eventId,
      trigger: "subscriber_threshold",
      subscriberCount: count,
      targetSubscribers: TARGET,
      video: {
        url: VIDEO_URL,
        title: VIDEO_TITLE,
        description: VIDEO_DESCRIPTION,
        tags: VIDEO_TAGS,
        privacyStatus: "public"
      },
      triggeredAt: new Date().toISOString()
    };

    const response = await fetch(MAKE_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(30000)
    });

    if (!response.ok) {
      throw new Error(`Make webhook送信失敗: HTTP ${response.status}`);
    }

    await redis("SET", STATE_KEY, JSON.stringify({
      eventId,
      dispatchedAt: new Date().toISOString(),
      subscriberCount: count
    }));

    console.log("Makeへ投稿イベントを送信しました。");
  } catch (error) {
    await redis("DEL", lockKey);
    throw error;
  }
}

main().catch(error => {
  console.error("実行エラー:", error.message);
  process.exitCode = 1;
});

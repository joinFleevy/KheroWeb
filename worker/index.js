const ALLOWED_ORIGINS = new Set([
  'https://kherouucourse.vercel.app',
  'http://localhost:4173',
  'http://127.0.0.1:4173'
]);

const BOT_UA_RE = /(bot|crawler|spider|facebookexternalhit|whatsapp|telegrambot|slackbot|discordbot|linkedinbot|pinterest|preview|headlesschrome|lighthouse)/i;

const ALLOWED_EVENTS = new Set([
  'ViewContent',
  'VSLPlay',
  'VSLMilestone',
  'PayJump',
  'TalkJump',
  'CopyPaymentID',
  'SendReceiptWhatsApp',
  'SendReceiptInstagram',
  'TalkFirstWhatsApp',
  'TalkFirstInstagram',
  'FaqOpen'
]);

const DETAIL_RULES = {
  CopyPaymentID: new Set(['baridimob', 'redotpay']),
  PayJump: new Set(['hero', 'header']),
  TalkJump: new Set(['hero', 'header']),
  VSLMilestone: new Set(['25', '50', '75', '100']),
  FaqOpen: new Set(['0', '1', '2', '3'])
};

const ALLOWED_SOURCES = new Set([
  'Instagram',
  'TikTok',
  'Facebook',
  'Telegram',
  'WhatsApp',
  'YouTube',
  'Google',
  'Direct',
  'Other'
]);

const RANGE_LABELS = {
  today: 'اليوم',
  '7d': 'آخر 7 أيام',
  '30d': 'آخر 30 يوم',
  all: 'من البداية'
};

const FAQ_LABELS = {
  '0': 'PC ضعيف بزاف، نقدر نطبق؟',
  '1': 'الدورة على البيسي برك ولا التليفون؟',
  '2': 'كيفاش نخلّص وما عنديش كارط؟',
  '3': 'كيفاش ندي الدورة بعد الدفع؟'
};

const ALGERIA_OFFSET_MS = 3600_000;
const encoder = new TextEncoder();

function escapeHtml(str) {
  return String(str || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function getAlgeriaTimeParts(nowMs = Date.now()) {
  const d = new Date(nowMs + ALGERIA_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const dateNum = d.getUTCDate();
  const day = d.toISOString().slice(0, 10);
  const hhmm = d.toISOString().slice(11, 16);
  const todayStartSec = Math.floor((Date.UTC(y, m, dateNum) - ALGERIA_OFFSET_MS) / 1000);
  return { day, hhmm, todayStartSec, nowSec: Math.floor(nowMs / 1000) };
}

function getRangeStartSec(range, todayStartSec) {
  if (range === 'today') return todayStartSec;
  if (range === '7d') return todayStartSec - 6 * 86400;
  if (range === '30d') return todayStartSec - 29 * 86400;
  return 0;
}

async function sha256Hex(input) {
  const buf = await crypto.subtle.digest('SHA-256', encoder.encode(input));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b))
  ]);
  return crypto.subtle.timingSafeEqual(hashA, hashB);
}

function corsHeadersFor(origin) {
  if (!origin || !ALLOWED_ORIGINS.has(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin'
  };
}

function sanitizeDetail(eventName, rawDetail) {
  const allowed = DETAIL_RULES[eventName];
  if (!allowed) return '';
  const val = String(rawDetail ?? '').trim();
  return allowed.has(val) ? val : '';
}

function makeBar(count, denom) {
  if (!denom || count <= 0) return '░░░░░░░░░░';
  const filled = Math.max(0, Math.min(10, Math.round((count / denom) * 10)));
  return '▓'.repeat(filled) + '░'.repeat(10 - filled);
}

function formatPct(count, denom) {
  if (!denom || count <= 0) return '0%';
  const raw = (count / denom) * 100;
  return (raw >= 10 ? raw.toFixed(0) : raw.toFixed(1).replace(/\.0$/, '')) + '%';
}

function buildDashboardKeyboard(view, range) {
  const ranges = [
    ['today', 'اليوم'],
    ['7d', '7 أيام'],
    ['30d', '30 يوم'],
    ['all', 'الكل']
  ];
  const row1 = ranges.map(([key, label]) => ({
    text: range === key ? `● ${label}` : label,
    callback_data: `s:${view}:${key}`
  }));
  const switchBtn =
    view === 'ov'
      ? { text: '🎬 الفيديو والأسئلة', callback_data: `s:dt:${range}` }
      : { text: '📊 الملخص', callback_data: `s:ov:${range}` };
  const row2 = [
    switchBtn,
    { text: '🔄 تحديث', callback_data: `s:${view}:${range}` }
  ];
  return { inline_keyboard: [row1, row2] };
}

function buildReplyKeyboard() {
  return {
    keyboard: [[{ text: '📊 الإحصائيات' }]],
    resize_keyboard: true,
    is_persistent: true
  };
}

async function queryStats(db, range) {
  const { hhmm, todayStartSec } = getAlgeriaTimeParts();
  const startSec = getRangeStartSec(range, todayStartSec);

  const [byDetailRes, byEventRes, receiptUniqRes, deviceRes, sourceRes, countryRes] = await db.batch([
    db
      .prepare('SELECT event, detail, COUNT(*) AS total, COUNT(DISTINCT visitor_hash) AS uniq FROM events WHERE ts >= ?1 GROUP BY event, detail')
      .bind(startSec),
    db
      .prepare('SELECT event, COUNT(*) AS total, COUNT(DISTINCT visitor_hash) AS uniq FROM events WHERE ts >= ?1 GROUP BY event')
      .bind(startSec),
    db
      .prepare("SELECT COUNT(DISTINCT visitor_hash) AS uniq FROM events WHERE ts >= ?1 AND event IN ('SendReceiptWhatsApp', 'SendReceiptInstagram')")
      .bind(startSec),
    db
      .prepare("SELECT device, COUNT(DISTINCT visitor_hash) AS uniq FROM events WHERE ts >= ?1 AND event = 'ViewContent' GROUP BY device")
      .bind(startSec),
    db
      .prepare("SELECT source, COUNT(DISTINCT visitor_hash) AS uniq FROM events WHERE ts >= ?1 AND event = 'ViewContent' GROUP BY source ORDER BY uniq DESC LIMIT 6")
      .bind(startSec),
    db
      .prepare("SELECT country, COUNT(DISTINCT visitor_hash) AS uniq FROM events WHERE ts >= ?1 AND event = 'ViewContent' AND country != '' GROUP BY country ORDER BY uniq DESC LIMIT 5")
      .bind(startSec)
  ]);

  const evMap = new Map();
  for (const r of byEventRes.results || []) {
    evMap.set(r.event, { total: Number(r.total) || 0, uniq: Number(r.uniq) || 0 });
  }

  const detMap = new Map();
  for (const r of byDetailRes.results || []) {
    detMap.set(`${r.event}:${r.detail || ''}`, { total: Number(r.total) || 0, uniq: Number(r.uniq) || 0 });
  }

  return {
    hhmm,
    evMap,
    detMap,
    receiptUniq: Number(receiptUniqRes.results?.[0]?.uniq) || 0,
    devices: deviceRes.results || [],
    sources: sourceRes.results || [],
    countries: countryRes.results || []
  };
}

function getStat(map, key) {
  return map.get(key) || { total: 0, uniq: 0 };
}

function renderDashboard(stats, view, range) {
  const rangeTitle = RANGE_LABELS[range] || RANGE_LABELS.today;
  const { hhmm, evMap, detMap, receiptUniq, devices, sources, countries } = stats;
  const views = getStat(evMap, 'ViewContent');
  const visitors = views.uniq;
  const totalVisits = views.total;

  if (view === 'dt') {
    const vslPlay = getStat(evMap, 'VSLPlay').uniq;
    const m25 = getStat(detMap, 'VSLMilestone:25').uniq;
    const m50 = getStat(detMap, 'VSLMilestone:50').uniq;
    const m75 = getStat(detMap, 'VSLMilestone:75').uniq;
    const m100 = getStat(detMap, 'VSLMilestone:100').uniq;

    const faqRows = ['0', '1', '2', '3']
      .map((idx) => ({
        idx,
        label: FAQ_LABELS[idx],
        uniq: getStat(detMap, `FaqOpen:${idx}`).uniq
      }))
      .sort((a, b) => b.uniq - a.uniq);

    const heroJump = getStat(detMap, 'PayJump:hero').uniq;
    const headerJump = getStat(detMap, 'PayJump:header').uniq;
    const heroTalk = getStat(detMap, 'TalkJump:hero').uniq;

    const topCountries =
      countries.length > 0
        ? countries.map((c) => `${escapeHtml(c.country)} (${c.uniq})`).join(' · ')
        : 'لا توجد بيانات بعد';

    const videoDenom = Math.max(vslPlay, 1);
    const lines = [
      `🎬 <b>KheroWeb · الفيديو والأسئلة</b> — ${rangeTitle}`,
      '────────────────────────',
      `▶️ <b>مشاهدة فيديو الشرح</b> (من أصل ${vslPlay} مشغّل):`,
      `${makeBar(vslPlay, videoDenom)}  <b>${vslPlay}</b>  بدأ الفيديو`,
      `${makeBar(m25, videoDenom)}  <b>${m25}</b>  وصل 25% (${vslPlay ? formatPct(m25, vslPlay) : '0%'})`,
      `${makeBar(m50, videoDenom)}  <b>${m50}</b>  وصل 50% (${vslPlay ? formatPct(m50, vslPlay) : '0%'})`,
      `${makeBar(m75, videoDenom)}  <b>${m75}</b>  وصل 75% (${vslPlay ? formatPct(m75, vslPlay) : '0%'})`,
      `${makeBar(m100, videoDenom)}  <b>${m100}</b>  كمّل الفيديو (${vslPlay ? formatPct(m100, vslPlay) : '0%'})`,
      '',
      '❓ <b>الأسئلة الأكثر فتحاً:</b>',
      ...faqRows.map((f) => `• <b>${f.uniq}</b> — ${escapeHtml(f.label)}`),
      '',
      `🧭 <b>مصدر الضغطات:</b> الهيرو ${heroJump} · الهيدر ${headerJump} · احكي معايا ${heroTalk}`,
      `🌍 <b>الدول:</b> ${topCountries}`,
      '────────────────────────',
      `🕒 آخر تحديث: ${hhmm} بتوقيت الجزائر`
    ];
    return { text: lines.join('\n'), reply_markup: buildDashboardKeyboard('dt', range) };
  }

  let mobileUniq = 0;
  let desktopUniq = 0;
  for (const row of devices) {
    if (row.device === 'desktop') desktopUniq += Number(row.uniq) || 0;
    else mobileUniq += Number(row.uniq) || 0;
  }
  const devDenom = mobileUniq + desktopUniq;
  const mobilePct = devDenom ? formatPct(mobileUniq, devDenom) : '0%';
  const desktopPct = devDenom ? formatPct(desktopUniq, devDenom) : '0%';

  const vslPlay = getStat(evMap, 'VSLPlay').uniq;
  const payJump = getStat(evMap, 'PayJump').uniq;
  const copyTotal = getStat(evMap, 'CopyPaymentID');

  const copyBaridi = getStat(detMap, 'CopyPaymentID:baridimob');
  const copyRedot = getStat(detMap, 'CopyPaymentID:redotpay');

  const receiptWa = getStat(evMap, 'SendReceiptWhatsApp').uniq;
  const receiptIg = getStat(evMap, 'SendReceiptInstagram').uniq;
  const talkWa = getStat(evMap, 'TalkFirstWhatsApp').uniq;
  const talkIg = getStat(evMap, 'TalkFirstInstagram').uniq;

  const sourceLine =
    sources.length > 0 && devDenom > 0
      ? sources.map((s) => `${escapeHtml(s.source)} (${formatPct(Number(s.uniq) || 0, devDenom)})`).join(' · ')
      : 'لا توجد بيانات بعد';

  const lines = [
    `📊 <b>KheroWeb · إحصائيات ${rangeTitle}</b>`,
    '────────────────────────',
    `👥 <b>الزوار:</b> ${visitors} فريد  (${totalVisits} زيارة)`,
    `📱 <b>الأجهزة:</b> موبايل ${mobilePct} · حاسوب ${desktopPct}`,
    '',
    '🎯 <b>مسار التحويل (Funnel):</b>',
    `${makeBar(visitors, visitors)}  <b>${visitors}</b>  دخول للصفحة`,
    `${makeBar(vslPlay, visitors)}  <b>${vslPlay}</b>  شغّل الفيديو (${formatPct(vslPlay, visitors)})`,
    `${makeBar(payJump, visitors)}  <b>${payJump}</b>  ضغط «اشترك معانا» (${formatPct(payJump, visitors)})`,
    `${makeBar(copyTotal.uniq, visitors)}  <b>${copyTotal.uniq}</b>  نسخ رقم الدفع (${formatPct(copyTotal.uniq, visitors)})`,
    `${makeBar(receiptUniq, visitors)}  <b>${receiptUniq}</b>  ضغط إرسال الوصل (${formatPct(receiptUniq, visitors)})`,
    '',
    '💳 <b>تفاصيل نسخ الدفع:</b>',
    `• BaridiMob RIP: <b>${copyBaridi.uniq}</b>${copyBaridi.total > copyBaridi.uniq ? ` (${copyBaridi.total} مرة)` : ''}`,
    `• RedotPay ID: <b>${copyRedot.uniq}</b>${copyRedot.total > copyRedot.uniq ? ` (${copyRedot.total} مرة)` : ''}`,
    '',
    '💬 <b>التواصل وإرسال الوصل:</b>',
    `• إرسال الوصل: واتساب <b>${receiptWa}</b> · إنستغرام <b>${receiptIg}</b>`,
    `• احكي معايا قبل الدفع: واتساب <b>${talkWa}</b> · إنستغرام <b>${talkIg}</b>`,
    '',
    `📣 <b>المصدر:</b> ${sourceLine}`,
    '────────────────────────',
    `🕒 آخر تحديث: ${hhmm} بتوقيت الجزائر`
  ];
  return { text: lines.join('\n'), reply_markup: buildDashboardKeyboard('ov', range) };
}

async function tgCall(env, method, payload) {
  const res = await fetch(`https://api.telegram.org/bot${env.TG_BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  return res.json();
}

async function handleIngest(request, env, ctx) {
  const origin = request.headers.get('Origin') || '';
  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    return new Response(null, { status: 403 });
  }
  const cors = corsHeadersFor(origin);

  const ua = request.headers.get('User-Agent') || '';
  const isLocalDev = origin.startsWith('http://localhost:') || origin.startsWith('http://127.0.0.1:');
  if (BOT_UA_RE.test(ua) && !(isLocalDev && /headlesschrome/i.test(ua))) {
    return new Response(null, { status: 204, headers: cors });
  }

  const contentLen = Number(request.headers.get('Content-Length') || '0');
  if (contentLen > 2048) {
    return Response.json({ error: 'Payload too large' }, { status: 413, headers: cors });
  }

  const rawText = await request.text();
  if (!rawText || rawText.length > 2048) {
    return Response.json({ error: 'Invalid payload size' }, { status: 400, headers: cors });
  }

  let data;
  try {
    data = JSON.parse(rawText);
  } catch {
    return Response.json({ error: 'Malformed JSON' }, { status: 400, headers: cors });
  }

  const eventName = typeof data?.e === 'string' ? data.e.trim() : '';
  if (!ALLOWED_EVENTS.has(eventName)) {
    return Response.json({ error: 'Unknown event' }, { status: 400, headers: cors });
  }

  const detail = sanitizeDetail(eventName, data?.d);
  const device = data?.dev === 'desktop' ? 'desktop' : 'mobile';
  const rawSrc = typeof data?.src === 'string' ? data.src.trim() : 'Direct';
  const source = ALLOWED_SOURCES.has(rawSrc) ? rawSrc : 'Other';
  const country = typeof request.cf?.country === 'string' ? request.cf.country.slice(0, 8) : '';

  const { day, nowSec } = getAlgeriaTimeParts();
  const ip = request.headers.get('CF-Connecting-IP') || '';
  const visitorHash = (await sha256Hex(`${day}|${ip}|${ua}|${env.VISITOR_SALT}`)).slice(0, 16);

  ctx.waitUntil(
    (async () => {
      try {
        await env.DB.prepare(
          'INSERT INTO events (ts, day, visitor_hash, event, detail, device, source, country) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)'
        )
          .bind(nowSec, day, visitorHash, eventName, detail, device, source, country)
          .run();
      } catch (err) {
        console.error(JSON.stringify({ message: 'd1 insert failed', event: eventName, error: err instanceof Error ? err.message : String(err) }));
      }
    })()
  );

  return new Response(null, { status: 204, headers: cors });
}

async function getOwnerUserId(db) {
  const row = await db.prepare("SELECT value FROM bot_config WHERE key = 'owner_user_id'").first();
  return row && row.value ? String(row.value) : null;
}

async function handleTelegram(request, env) {
  const headerSecret = request.headers.get('X-Telegram-Bot-Api-Secret-Token') || '';
  const authorized = await timingSafeEqualStr(headerSecret, env.TG_WEBHOOK_SECRET || '');
  if (!authorized) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const update = await request.json().catch(() => null);
  if (!update || typeof update !== 'object') {
    return Response.json({ ok: true });
  }

  const msg = update.message;
  const cb = update.callback_query;
  const from = msg?.from || cb?.from;
  const chatId = msg?.chat?.id ?? cb?.message?.chat?.id;
  if (!from?.id || !chatId) {
    return Response.json({ ok: true });
  }

  const fromId = String(from.id);
  let ownerId = await getOwnerUserId(env.DB);

  if (!ownerId) {
    if (cb) {
      await tgCall(env, 'answerCallbackQuery', {
        callback_query_id: cb.id,
        text: '🔒 فعّل البوت الأول عبر رابط التفعيل.',
        show_alert: true
      });
      return Response.json({ ok: true });
    }

    const text = (msg?.text || '').trim();
    const match = /^\/start(?:\s+(\S+))?$/i.exec(text);
    const code = match?.[1] || '';
    const validClaim = await timingSafeEqualStr(code, env.OWNER_CLAIM_CODE || '');
    if (!validClaim) {
      await tgCall(env, 'sendMessage', {
        chat_id: chatId,
        text: '🔒 هذا البوت خاص بصاحب موقع KheroWeb فقط.'
      });
      return Response.json({ ok: true });
    }

    await env.DB.prepare("INSERT OR IGNORE INTO bot_config (key, value) VALUES ('owner_user_id', ?1)")
      .bind(fromId)
      .run();
    ownerId = await getOwnerUserId(env.DB);
    if (!ownerId || !(await timingSafeEqualStr(fromId, ownerId))) {
      await tgCall(env, 'sendMessage', { chat_id: chatId, text: '🔒 البوت مفعّل من قبل.' });
      return Response.json({ ok: true });
    }

    console.log(JSON.stringify({ message: 'telegram owner claimed', ownerId }));
    const stats = await queryStats(env.DB, 'today');
    const dash = renderDashboard(stats, 'ov', 'today');

    await tgCall(env, 'sendMessage', {
      chat_id: chatId,
      text: `✅ تم تفعيل بوت إحصائيات <b>KheroWeb</b> لحسابك فقط.\nاضغط <b>📊 الإحصائيات</b> تحت أي وقت باش تشوف الأرقام.`,
      parse_mode: 'HTML',
      reply_markup: buildReplyKeyboard()
    });
    await tgCall(env, 'sendMessage', {
      chat_id: chatId,
      text: dash.text,
      parse_mode: 'HTML',
      reply_markup: dash.reply_markup
    });
    return Response.json({ ok: true });
  }

  const isOwner = await timingSafeEqualStr(fromId, ownerId);
  if (!isOwner) {
    if (cb) {
      await tgCall(env, 'answerCallbackQuery', {
        callback_query_id: cb.id,
        text: '🔒 غير مصرح.',
        show_alert: true
      });
    } else {
      await tgCall(env, 'sendMessage', { chat_id: chatId, text: '🔒 غير مصرح.' });
    }
    return Response.json({ ok: true });
  }

  if (cb) {
    const rawData = String(cb.data || '');
    const m = /^s:(ov|dt):(today|7d|30d|all)$/.exec(rawData);
    const view = m ? m[1] : 'ov';
    const range = m ? m[2] : 'today';
    const stats = await queryStats(env.DB, range);
    const dash = renderDashboard(stats, view, range);

    const editRes = await tgCall(env, 'editMessageText', {
      chat_id: chatId,
      message_id: cb.message.message_id,
      text: dash.text,
      parse_mode: 'HTML',
      reply_markup: dash.reply_markup
    });

    const notModified =
      editRes &&
      editRes.ok === false &&
      typeof editRes.description === 'string' &&
      editRes.description.includes('message is not modified');

    await tgCall(env, 'answerCallbackQuery', {
      callback_query_id: cb.id,
      text: notModified ? 'الأرقام محدثة بالفعل ✅' : ''
    });
    return Response.json({ ok: true });
  }

  const stats = await queryStats(env.DB, 'today');
  const dash = renderDashboard(stats, 'ov', 'today');
  if ((msg?.text || '').trim().startsWith('/start')) {
    await tgCall(env, 'sendMessage', {
      chat_id: chatId,
      text: '👋 أهلاً خيرو! زر <b>📊 الإحصائيات</b> راهو مثبّت تحت ديما.',
      parse_mode: 'HTML',
      reply_markup: buildReplyKeyboard()
    });
  }
  await tgCall(env, 'sendMessage', {
    chat_id: chatId,
    text: dash.text,
    parse_mode: 'HTML',
    reply_markup: dash.reply_markup
  });
  return Response.json({ ok: true });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      if (request.method === 'GET' && url.pathname === '/health') {
        return Response.json({ ok: true });
      }

      if (url.pathname === '/e') {
        if (request.method === 'OPTIONS') {
          const origin = request.headers.get('Origin') || '';
          if (origin && !ALLOWED_ORIGINS.has(origin)) {
            return new Response(null, { status: 403 });
          }
          return new Response(null, { status: 204, headers: corsHeadersFor(origin) });
        }
        if (request.method === 'POST') {
          return await handleIngest(request, env, ctx);
        }
        return Response.json({ error: 'Method not allowed' }, { status: 405 });
      }

      if (url.pathname === '/tg' && request.method === 'POST') {
        return await handleTelegram(request, env);
      }

      return Response.json({ error: 'Not found' }, { status: 404 });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(JSON.stringify({ message: 'unhandled worker error', path: url.pathname, error: message }));
      return Response.json({ error: 'Internal server error' }, { status: 500 });
    }
  }
};

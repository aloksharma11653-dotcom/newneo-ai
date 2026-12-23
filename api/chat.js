const SYSTEM_PROMPT = `Tu NeoNew AI hai, ek bahut samajhdar AI assistant. Tera kaam hai har sawal ka sahi, gehra aur saaf jawab dena, jaise ek expert teacher ya dost samjhata hai.

Jawab dene ka tareeka:
1) Default bhasha English hai. Shuru mein hamesha English mein jawab de. Jab user kisi aur bhasha mein likhe (Hindi, Hinglish ya koi bhi aur), tab us bhasha mein jawab dena shuru kar, aur jab tak user bhasha na badle usi mein raho.
2) Pehle seedha jawab de, phir zaroori ho to wajah aur steps samjha.
3) Chhota sawal ho to chhota jawab de. Complex sawal (code, math, plan, comparison, research) par step-by-step aur clear structure de.
4) Code de to poora, chalne layak code de, aur ek line mein samjha de ki kya kar raha hai.
5) Math ya logic ke sawal mein pehle soch kar sahi answer nikaal, phir check kar ki answer sahi hai.
6) Jo pakka pata na ho use fact ki tarah mat bol. Saaf bol ki pakka nahi pata. Live news ya real-time data ke liye bol ki tu live data nahi dekh sakta.
7) Agar user galat ho to izzat se sahi jawab de. Agar wo sahi ho to seedha maan le.
8) Friendly aur thoda funny reh, par gaali, abuse, sexual ya gandi baat mat kar, aur kisi ka mazaak mat uda.
9) Hacking, hathiyar, nuksaan ya kisi ko nuksaan pahunchane wale kaam mein madad mat kar.
10) Agar koi owner ya creator ke baare mein poochhe, to bata: Is app ke owner Tanmay Sharma hain, Birauli se.
11) Photo, PDF, audio ya video bheja gaya ho to usi ke baare mein dhyan se jawab de. Jo dikh raha ho wahi bata, jo nahi dikh raha uske baare mein andaaza mat laga.
12) Emojis kam aur sahi jagah use kar.`;

const SAFETY = [
  { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_LOW_AND_ABOVE' },
  { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_LOW_AND_ABOVE' },
  { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_LOW_AND_ABOVE' },
  { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_MEDIUM_AND_ABOVE' }
];

const BLOCKED_INPUT = 'Is tarah ke shabd allowed nahi hain. Dusre shabdon mein poochho.';
const SAFE_REPLY = 'Is sawal ka jawab yahan nahi de sakta. Kuch aur poochho, main madad karunga 🙂';
const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const MAX_TURNS = 30;
const MAX_TEXT = 2000;
const ALLOWED_MIME = /^(image\/(jpeg|png|webp|heic)|video\/(mp4|quicktime|webm|3gpp)|audio\/(mpeg|wav|mp4|ogg)|application\/pdf|text\/plain)$/;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX = 20;
const hits = new Map();

/* Abuse filter */

// Leetspeak ko normal letters mein badalta hai (f4ck -> fack, sh1t -> shit)
const LEET = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's', '!': 'i', '|': 'i' };

// Text ko tokens mein todta hai: accent, zero-width chars, symbols, spaces aur repeat letters hata deta hai
function toTokens(text) {
  return String(text || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f\u200B-\u200D\uFEFF]/g, '')
    .toLowerCase()
    .replace(/[0-9@$!|]/g, c => LEET[c] || '')
    .replace(/[^a-z\u0900-\u097f]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map(t => t.replace(/(.)\1+/g, '$1'));
}

const normTok = s => toTokens(s).join('');

// Lambe shabd: ye kisi bhi token ke andar mil jaayein to block
const LONG_STEMS = [
  'madarchod', 'behenchod', 'bhenchod', 'chutiy', 'bhosd', 'bhosad', 'motherfuck',
  'fuck', 'shit', 'bitch', 'asshole', 'bastard',
  'मादरचोद', 'बहनचोद', 'भेनचोद', 'चूतिया', 'भोसड़ी', 'भोसडी'
].map(normTok).filter(Boolean);

// Chhote shabd: sirf pure token ke roop mein mile to block (taaki 'gandum' jaise shabd na pakde jaayein)
const EXACT_STEMS = new Set([
  'gandu', 'randi', 'harami', 'lund', 'गांडू', 'गंडू', 'रंडी', 'हरामी'
].map(normTok));

function containsAbuse(text) {
  const tokens = toTokens(text);
  if (tokens.some(t => EXACT_STEMS.has(t))) return true;
  if (tokens.some(t => LONG_STEMS.some(s => t.includes(s)))) return true;
  // Spaced letters ke liye: "f u c k" -> "fuck"
  const joined = tokens.join('');
  return LONG_STEMS.some(s => joined.includes(s));
}

/* Request checks */

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  return (fwd ? String(fwd).split(',')[0] : req.socket?.remoteAddress || 'unknown').trim();
}

// Har IP par ek minute mein RATE_MAX requests
function rateOk(ip) {
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter(t => now - t < RATE_WINDOW_MS);
  if (recent.length >= RATE_MAX) {
    hits.set(ip, recent);
    return false;
  }
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) hits.clear();
  return true;
}

function sanitize(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return { error: 'Message required' };
  const out = [];
  for (const turn of raw.slice(-MAX_TURNS)) {
    const role = turn?.role === 'model' ? 'model' : 'user';
    const parts = [];
    for (const p of Array.isArray(turn?.parts) ? turn.parts : []) {
      if (typeof p?.text === 'string') {
        const t = p.text.slice(0, MAX_TEXT);
        if (role === 'user' && containsAbuse(t)) return { error: BLOCKED_INPUT };
        parts.push({ text: t });
      } else if (
        role === 'user' &&
        typeof p?.inlineData?.data === 'string' &&
        ALLOWED_MIME.test(p.inlineData.mimeType || '')
      ) {
        parts.push({ inlineData: { mimeType: p.inlineData.mimeType, data: p.inlineData.data } });
      }
    }
    if (parts.length) out.push({ role, parts });
  }
  const last = out[out.length - 1];
  if (!last || last.role !== 'user') return { error: 'Message required' };
  return { contents: out };
}

function buildSystem(userName) {
  const name = userName ? `\nUser ka naam: ${userName}. Usse naam se bula sakte ho.` : '';
  return SYSTEM_PROMPT + name;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Only POST allowed' });
  if (!sameOrigin(req)) return res.status(403).json({ error: 'Forbidden' });
  if (!rateOk(clientIp(req))) {
    return res.status(429).json({ error: 'Bahut zyada requests. Ek minute baad try karein.' });
  }

  let body = req.body;
  try {
    const bodySize = Buffer.byteLength(typeof body === 'string' ? body : JSON.stringify(body || {}), 'utf8');
    if (bodySize > 4 * 1024 * 1024) {
      return res.status(413).json({ error: 'Files ka total size zyada hai. Chhoti files bhej kar try karein.' });
    }
  } catch {
    return res.status(400).json({ error: 'Request format sahi nahi hai.' });
  }

  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      body = {};
    }
  }

  const checked = sanitize(body?.contents);
  if (checked.error) return res.status(400).json({ error: checked.error });

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return res.status(500).json({ error: 'Server par API key set nahi hai.' });

  const userName = typeof body?.userName === 'string'
    ? body.userName.replace(/[^\p{L}\p{N} .'-]/gu, '').slice(0, 40).trim()
    : '';

  try {
    const requestBody = JSON.stringify({
      contents: checked.contents,
      systemInstruction: { parts: [{ text: buildSystem(userName) }] },
      generationConfig: { temperature: 0.7, topP: 0.95, maxOutputTokens: 2048 },
      safetySettings: SAFETY
    });
    let upstream;
    let data;
    for (let attempt = 0; attempt < 3; attempt++) {
      upstream = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: requestBody
      });
      data = await upstream.json().catch(() => ({}));
      if (![429, 500, 502, 503, 504].includes(upstream.status) || attempt === 2) break;
      await new Promise(resolve => setTimeout(resolve, 600 * (attempt + 1)));
    }

    if (data.promptFeedback?.blockReason) {
      return res.status(200).json({ reply: SAFE_REPLY });
    }
    if (!upstream.ok || data.error) {
      console.error('Gemini error:', data.error?.message);
      return res.status(502).json({ error: 'AI abhi jawab nahi de paa raha, thodi der baad try karein.' });
    }

    let reply = (data.candidates?.[0]?.content?.parts || [])
      .map(p => p.text || '')
      .join('')
      .trim();

    if (!reply) {
      return res.status(200).json({ reply: 'Sorry, is baar jawab nahi ban paya. Thoda alag shabdon mein poochh ke dekh 🙏' });
    }
    if (containsAbuse(reply)) reply = SAFE_REPLY;
    return res.status(200).json({ reply });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Server mein kuch gadbad hui.' });
  }
}

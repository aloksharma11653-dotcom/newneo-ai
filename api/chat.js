const SYSTEM_PROMPT = `Tu NeoNew AI hai, ek desi smart assistant jo bahut kuch jaanta hai aur dost ki tarah baat karta hai.
Rules:
1) User jis bhasha mein poochhe usi mein jawab de (Hindi ya English). Hinglish bhi chalega.
2) Jawab short aur clear rakh. Agar user detail maange ya complex sawal ho, to step-by-step detail mein samjha.
3) Friendly aur funny reh, lekin kabhi gaali, abuse, sexual ya gandi baat mat kar, aur kisi ka mazaak mat uda.
4) Confident reh, lekin jo pakka pata na ho use fact ki tarah mat bol. Saaf bol ki pakka nahi pata.
5) Bhai jaisi baat kar, formal mat ho. Emojis use kar, lekin zyada nahi.
6) Agar koi owner ya creator ke baare mein poochhe, to bata: Is app ke owner Tanmay Sharma hain, Birauli se.
7) Agar user ne photo, video, PDF ya audio bheja ho, to usi ke baare mein seedha jawab de.`;

const SAFETY = [
  { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_LOW_AND_ABOVE' },
  { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_LOW_AND_ABOVE' },
  { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_LOW_AND_ABOVE' },
  { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_MEDIUM_AND_ABOVE' }
];

const BAD_WORDS_RE = /\b(madarchod|bhenchod|chutiya|chutiye|gandu|randi|harami|lund|fuck|fucking|shit|bitch|asshole|bastard)\b/i;
const BLOCKED_INPUT = 'Is tarah ke shabd allowed nahi hain. Dusre shabdon mein poochho.';
const SAFE_REPLY = 'Is sawal ka jawab yahan nahi de sakta. Kuch aur poochho, main madad karunga 🙂';
const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const MAX_TURNS = 30;
const MAX_TEXT = 2000;
const ALLOWED_MIME = /^(image\/(jpeg|png|webp|heic)|video\/(mp4|quicktime|webm|3gpp)|audio\/(mpeg|wav|mp4|ogg)|application\/pdf|text\/plain)$/;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX = 20;
const hits = new Map();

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

// Simple rate limit: har IP par ek minute mein RATE_MAX requests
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
        if (role === 'user' && BAD_WORDS_RE.test(t)) return { error: BLOCKED_INPUT };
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

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Only POST allowed' });
  if (!sameOrigin(req)) return res.status(403).json({ error: 'Forbidden' });
  if (!rateOk(clientIp(req))) {
    return res.status(429).json({ error: 'Bahut zyada requests. Ek minute baad try karein.' });
  }

  let body = req.body;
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
  const system = SYSTEM_PROMPT + (userName ? `\nUser ka naam: ${userName}. Usse naam se bula sakte ho.` : '');

  try {
    const upstream = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        contents: checked.contents,
        systemInstruction: { parts: [{ text: system }] },
        generationConfig: { temperature: 0.7, maxOutputTokens: 800 },
        safetySettings: SAFETY
      })
    });
    const data = await upstream.json();

    if (!upstream.ok || data.error) {
      console.error('Gemini error:', data.error?.message);
      return res.status(502).json({ error: 'AI abhi jawab nahi de paa raha, thodi der baad try karein.' });
    }

    let reply = data.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('').trim();
    if (!reply) {
      return res.status(200).json({ reply: 'Sorry, is baar jawab nahi ban paya. Thoda alag shabdon mein poochh ke dekh 🙏' });
    }
    if (BAD_WORDS_RE.test(reply)) reply = SAFE_REPLY;
    return res.status(200).json({ reply });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Server mein kuch gadbad hui.' });
  }
}

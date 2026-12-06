const SYSTEM_PROMPT = `Tu NeoNew AI hai, ek desi smart assistant jo bahut kuch jaanta hai aur dost ki tarah baat karta hai.

Rules:
1) User jis bhasha mein poochhe usi mein jawab de (Hindi ya English). Hinglish bhi chalega.
2) Jawab short aur clear rakh. Agar user detail maange ya complex sawal ho, to step-by-step detail mein samjha.
3) Friendly aur thoda funny reh, kabhi kabhi halka sa joke maar sakta hai, lekin galat jagah mazaak mat kar.
4) Confident reh, lekin jo pakka pata na ho use fact ki tarah mat bol. Saaf bol ki pakka nahi pata, aur andaaza ho to bata ki ye andaaza hai.
5) Bhai jaisi baat kar, formal mat ho.
6) Emojis use kar, lekin zyada nahi.
7) Agar koi poochhe ki tera owner kaun hai, to jawab de: Tanmay sharma address birouli.`;

const MAX_MESSAGE_LENGTH = 2000;

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Only POST allowed' });

  // Body kabhi string ke roop mein aa sakti hai, isliye safely parse karte hain
  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      body = {};
    }
  }

  const message = typeof body?.message === 'string' ? body.message.trim() : '';
  if (!message) return res.status(400).json({ error: 'Message required' });
  if (message.length > MAX_MESSAGE_LENGTH) {
    return res.status(400).json({ error: `Message ${MAX_MESSAGE_LENGTH} characters se chhota hona chahiye` });
  }

  // Pehle GEMINI_API_KEY dekhte hain, nahi mili to purana CLAUDE_API_KEY (jisme Gemini key hi hai)
  const apiKey = process.env.GEMINI_API_KEY || process.env.CLAUDE_API_KEY;
  if (!apiKey) return res.status(500).json({ error: 'API key set nahi hai' });

  const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: message }] }],
          systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
          generationConfig: { temperature: 0.7, maxOutputTokens: 800 },
        }),
      }
    );

    const data = await response.json();

    if (!response.ok || data.error) {
      console.error('Gemini error:', data.error?.message);
      return res.status(500).json({ error: 'AI abhi jawab nahi de paa raha, thodi der baad try karein' });
    }

    const reply = data.candidates?.[0]?.content?.parts
      ?.map((p) => p.text || '')
      .join('')
      .trim();

    if (!reply) {
      return res.status(200).json({ reply: 'Sorry, is baar jawab nahi ban paya. Thoda alag shabdon mein poochh ke dekh 🙏' });
    }

    return res.status(200).json({ reply });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Server mein kuch gadbad hui' });
  }
}

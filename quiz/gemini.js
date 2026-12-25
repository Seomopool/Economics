// Gemini API (REST, 브라우저 fetch)
const BASE = 'https://generativelanguage.googleapis.com/v1beta';

export class GeminiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function call(path, key, opts = {}) {
  let res;
  try {
    res = await fetch(BASE + path, {
      ...opts,
      headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
    });
  } catch {
    throw new GeminiError(0, 'NETWORK', '네트워크 오류');
  }
  if (!res.ok) {
    let j = {};
    try { j = await res.json(); } catch { /* ignore */ }
    const er = j.error || {};
    throw new GeminiError(res.status, er.status || '', er.message || res.statusText);
  }
  return res;
}

// 텍스트 생성용 모델만 (임베딩·음성·이미지 등 제외)
const SKIP = /(embed|tts|image|imagen|veo|live|audio|native|robotics|aqa|learnlm|computer)/i;

export async function listModels(key) {
  const out = [];
  let token = '';
  do {
    const r = await (await call(`/models?pageSize=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`, key)).json();
    for (const m of r.models || []) {
      const id = String(m.name || '').replace(/^models\//, '');
      if (!id.startsWith('gemini') || SKIP.test(id)) continue;
      if (!(m.supportedGenerationMethods || []).includes('generateContent')) continue;
      out.push({ id, name: m.displayName || id });
    }
    token = r.nextPageToken || '';
  } while (token);
  return out;
}

// 키와 모델 확인 (models.get)
export async function getModel(key, model) {
  return (await call(`/models/${model}`, key)).json();
}

const ver = (id) => parseFloat((id.match(/gemini-(\d+(?:\.\d+)?)/) || [])[1] || '0');
const unstable = (id) => /(preview|exp|latest)/.test(id);

// 기본 선택: 가장 최신의 정식 pro → 정식 flash(lite 제외) → 첫 모델
export function pickDefault(models) {
  const ids = models.map((m) => m.id);
  const best = (f) => ids.filter(f).sort((a, b) => ver(b) - ver(a))[0];
  return best((id) => /-pro$/.test(id) && !unstable(id))
    || best((id) => /-flash$/.test(id) && !unstable(id))
    || best((id) => /pro/.test(id))
    || best((id) => /flash/.test(id) && !/lite/.test(id))
    || ids[0] || '';
}

const toContents = (messages) => messages.map((m) => ({
  role: m.role === 'assistant' ? 'model' : 'user',
  parts: [{ text: m.content }],
}));

const textOf = (cand) => (cand?.content?.parts || []).filter((p) => p.text && !p.thought).map((p) => p.text).join('');

export async function streamText({ key, model, system, messages, maxTokens = 8192, onText }) {
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: toContents(messages),
    generationConfig: { maxOutputTokens: maxTokens },
  };
  const res = await call(`/models/${model}:streamGenerateContent?alt=sse`, key, { method: 'POST', body: JSON.stringify(body) });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '', text = '', finish = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      let j;
      try { j = JSON.parse(line.slice(5).trim()); } catch { continue; }
      if (j.promptFeedback?.blockReason) finish = 'BLOCKED';
      const c = j.candidates?.[0];
      if (!c) continue;
      const t = textOf(c);
      if (t) { text += t; onText?.(text); }
      if (c.finishReason) finish = c.finishReason;
    }
  }
  return { text, finish };
}

// JSON Schema → Gemini responseSchema (OpenAPI 부분집합, 대문자 타입)
function toGeminiSchema(s) {
  const o = { type: String(s.type).toUpperCase() };
  if (s.description) o.description = s.description;
  if (s.enum) o.enum = s.enum;
  if (s.items) o.items = toGeminiSchema(s.items);
  if (s.properties) {
    o.properties = Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, toGeminiSchema(v)]));
    o.propertyOrdering = Object.keys(s.properties);
  }
  if (s.required) o.required = s.required;
  return o;
}

function parseJSON(text) {
  const t = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try { return JSON.parse(t); } catch { /* fallthrough */ }
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
  throw new Error('응답을 해석하지 못했습니다.');
}

export async function generateJSON({ key, model, system, user, schema, maxTokens = 8192 }) {
  const send = async (withSchema) => {
    const generationConfig = { maxOutputTokens: maxTokens, responseMimeType: 'application/json' };
    if (withSchema) generationConfig.responseSchema = toGeminiSchema(schema);
    const sys = withSchema ? system : `${system}\n다음 키를 가진 JSON 객체 하나만 출력한다: ${Object.keys(schema.properties).join(', ')}`;
    const body = { systemInstruction: { parts: [{ text: sys }] }, contents: [{ role: 'user', parts: [{ text: user }] }], generationConfig };
    return (await call(`/models/${model}:generateContent`, key, { method: 'POST', body: JSON.stringify(body) })).json();
  };
  let r;
  try {
    r = await send(true);
  } catch (err) {
    // 스키마 형식을 받지 않는 모델이면 스키마 없이 다시 시도
    if (err instanceof GeminiError && err.status === 400 && /schema/i.test(err.message)) r = await send(false);
    else throw err;
  }
  if (r.promptFeedback?.blockReason) throw new Error('채점할 수 없는 답안입니다.');
  const text = textOf(r.candidates?.[0]);
  if (!text) throw new Error('빈 응답');
  return parseJSON(text);
}

import { QUESTIONS as SET1, CHAPTERS } from './data.js';
import { QUESTIONS2 as SET2 } from './data2.js';
import * as gemini from './gemini.js';

const QUESTIONS = [...SET1.map((q) => ({ ...q, s: 1 })), ...SET2.map((q) => ({ ...q, s: 2 }))];

const SDK_URL = './vendor/anthropic-sdk.mjs'; // @anthropic-ai/sdk 1.10.0 (esbuild 번들)
const MODEL = 'claude-sonnet-5-5';
const KIND = { c: '개념', n: '계산·자료', e: '논술' };
const LEVEL = { 1: '쉬움', 2: '보통', 3: '어려움' };
const SETS = { 1: '세트 1', 2: '세트 2' };
const VIEW = { new: '안 푼 문제', wrong: '오답' };
const TYPE = { term: '단답', ox: 'O/X', mc: '선택', num: '계산', essay: '논술' };

// ───────── storage ─────────
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};

const state = {
  filter: { c: 'all', k: 'all', l: 'all', s: 'all', v: 'all', ...store.get('quiz.filter', {}) },
  progress: store.get('quiz.progress', {}),
  miss: store.get('quiz.miss', {}),
  idx: 0,
  list: [],
  chats: {},
};

const getKey = () => store.get('quiz.key', '');
const getGKey = () => store.get('quiz.gkey', '');
const getGModel = () => store.get('quiz.gmodel', '');
// 사용할 AI: 저장된 선택, 없으면 키가 있는 쪽
const provider = () => store.get('quiz.provider', getKey() || !getGKey() ? 'claude' : 'gemini');
const aiReady = () => (provider() === 'gemini' ? !!(getGKey() && getGModel()) : !!getKey());
const aiName = () => (provider() === 'gemini' ? `Gemini · ${getGModel()}` : 'Claude Sonnet');

// ───────── helpers ─────────
const $ = (s, el = document) => el.querySelector(s);
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const stripTags = (s) => String(s).replace(/<table[\s\S]*?<\/table>/g, (t) => '\n' + tableToText(t) + '\n').replace(/<[^>]+>/g, '');
function tableToText(t) {
  return t.split(/<\/tr>/).map((r) => r.replace(/<\/t[hd]>/g, ' | ').replace(/<[^>]+>/g, '').trim()).filter(Boolean).join('\n');
}
const norm = (s) => String(s).toLowerCase().replace(/[\s·.,'"()\-_]/g, '');
const math = (el) => {
  if (window.renderMathInElement) {
    window.renderMathInElement(el, {
      delimiters: [{ left: '\\[', right: '\\]', display: true }, { left: '\\(', right: '\\)', display: false }],
      throwOnError: false,
    });
  }
};
const fmtNum = (n) => (Number.isInteger(n) ? n.toLocaleString('ko-KR') : String(n));

// 간단한 마크다운 → HTML (굵게, 목록, 줄바꿈)
function md(text) {
  const lines = esc(text).split('\n');
  let out = '', inList = false;
  for (const raw of lines) {
    const line = raw.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>');
    const m = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/);
    if (m) { if (!inList) { out += '<ul>'; inList = true; } out += `<li>${m[1]}</li>`; continue; }
    if (inList) { out += '</ul>'; inList = false; }
    const hd = line.match(/^#{1,4}\s+(.*)$/);
    if (hd) out += `<p><b>${hd[1]}</b></p>`;
    else if (line.trim()) out += `<p>${line}</p>`;
  }
  if (inList) out += '</ul>';
  return out;
}

// ───────── filtering ─────────
// 오답: 객관식은 틀린 것, 논술은 AI 채점 6점 미만
function isWrong(q) {
  const p = state.progress[q.id];
  if (!p) return false;
  if (q.t === 'essay') return !!p.grade && p.grade.score < 6;
  return p.ok === false;
}

function applyFilter() {
  const f = state.filter;
  state.list = QUESTIONS.filter((q) =>
    (f.s === 'all' || String(q.s) === f.s) &&
    (f.v === 'all' || (f.v === 'new' ? !state.progress[q.id] : isWrong(q))) &&
    (f.c === 'all' || String(q.c) === f.c) &&
    (f.k === 'all' || q.k === f.k) &&
    (f.l === 'all' || String(q.l) === f.l));
  state.idx = Math.min(state.idx, Math.max(0, state.list.length - 1));
  store.set('quiz.filter', f);
}

function renderFilters() {
  const groups = [
    ['s', '세트', [['all', '전체'], ...Object.entries(SETS)]],
    ['v', '보기', [['all', '전체'], ...Object.entries(VIEW)]],
    ['c', '장', [['all', '전체'], ...Object.keys(CHAPTERS).map((c) => [c, `${c}장`])]],
    ['k', '유형', [['all', '전체'], ...Object.entries(KIND)]],
    ['l', '난이도', [['all', '전체'], ...Object.entries(LEVEL)]],
  ];
  const wrap = $('#filters');
  wrap.replaceChildren(...groups.map(([key, label, opts]) =>
    h('div', { class: 'fgroup', role: 'group', 'aria-label': label },
      h('span', { class: 'flabel' }, label),
      h('div', { class: 'seg' }, opts.map(([v, t]) =>
        h('button', {
          class: 'seg-btn' + (state.filter[key] === v ? ' on' : ''),
          'aria-pressed': state.filter[key] === v ? 'true' : 'false',
          onclick: () => { state.filter[key] = v; state.idx = 0; applyFilter(); renderAll(); },
        }, t))))));
}

function renderStats() {
  const done = state.list.filter((q) => state.progress[q.id]);
  const right = done.filter((q) => state.progress[q.id].ok === true).length;
  const objDone = done.filter((q) => q.t !== 'essay').length;
  $('#stats').replaceChildren(
    h('span', {}, `${done.length} / ${state.list.length}`),
    h('span', { class: 'dot' }, '·'),
    h('span', {}, `정답 ${right} / ${objDone}`),
    ...(done.length ? [h('button', { class: 'link', onclick: resetFiltered }, '초기화')] : []),
  );
}

function resetFiltered() {
  if (!confirm('현재 목록의 기록을 지울까요?')) return;
  for (const q of state.list) delete state.progress[q.id];
  store.set('quiz.progress', state.progress);
  renderAll();
}

function renderGrid() {
  $('#grid').replaceChildren(...state.list.map((q, i) => {
    const p = state.progress[q.id];
    let cls = 'cell';
    if (i === state.idx) cls += ' cur';
    if (p) cls += isWrong(q) ? ' ng' : p.ok === true || (p.grade && p.grade.score >= 6) ? ' ok' : ' done';
    return h('button', { class: cls, 'aria-label': `${i + 1}번`, onclick: () => { state.idx = i; renderAll(); } }, String(i + 1));
  }));
}

// ───────── question ─────────
function renderQuestion() {
  const box = $('#question');
  const q = state.list[state.idx];
  if (!q) { box.replaceChildren(h('p', { class: 'empty' }, '해당하는 문제가 없습니다.')); return; }
  const p = state.progress[q.id];

  const head = h('div', { class: 'qhead' },
    h('span', { class: 'chip' }, `${q.c}장 ${CHAPTERS[q.c]}`),
    h('span', { class: 'chip' }, KIND[q.k]),
    h('span', { class: 'chip' }, TYPE[q.t]),
    h('span', { class: `chip lv${q.l}` }, LEVEL[q.l]),
    q.s === 2 ? h('span', { class: 'chip' }, '세트 2') : null,
    state.miss[q.id] ? h('span', { class: 'chip miss' }, `오답 ${state.miss[q.id]}회`) : null,
    h('span', { class: 'qno' }, `${state.idx + 1} / ${state.list.length}`));

  const body = h('div', { class: 'qtext', html: q.q });
  const img = q.img ? h('figure', { class: 'qimg' }, h('img', { src: q.img, alt: '문제 그림', loading: 'lazy' })) : null;

  const card = h('article', { class: 'card' }, head, body, img, renderInput(q, p));
  const after = h('div', { id: 'after' });
  box.replaceChildren(card, after);
  if (p) renderAfter(q, p);
  math(card);
}

function renderInput(q, p) {
  const locked = !!p;
  const form = h('form', { class: 'answer', onsubmit: (e) => { e.preventDefault(); submit(q, form); } });

  if (q.t === 'ox') {
    const row = h('div', { class: 'ox' }, [true, false].map((v) => {
      let cls = 'ox-btn';
      if (locked) {
        if (p.ans === v) cls += ' picked';
        if (q.a === v) cls += ' right';
      }
      return h('button', { type: 'button', class: cls, disabled: locked, onclick: () => submit(q, form, v) }, v ? 'O' : 'X');
    }));
    form.append(row);
    return form;
  }

  if (q.t === 'mc') {
    const list = h('div', { class: 'opts' }, q.o.map((txt, i) => {
      let cls = 'opt';
      if (locked) {
        if (p.ans.includes(i)) cls += ' picked';
        if (q.a.includes(i)) cls += ' right';
        else if (p.ans.includes(i)) cls += ' wrong';
      }
      return h('label', { class: cls },
        h('input', { type: 'checkbox', name: 'o', value: i, disabled: locked, checked: locked && p.ans.includes(i) }),
        h('span', { class: 'onum' }, String(i + 1)),
        h('span', { class: 'otext', html: txt }));
    }));
    form.append(list);
    if (!locked) form.append(h('div', { class: 'actions' }, h('button', { class: 'btn primary', type: 'submit' }, '제출')));
    return form;
  }

  if (q.t === 'essay') {
    const ta = h('textarea', { name: 'a', rows: 8, placeholder: '답안', disabled: locked, 'aria-label': '답안' });
    if (locked) ta.value = p.ans;
    form.append(ta);
    if (!locked) form.append(h('div', { class: 'actions' }, h('button', { class: 'btn primary', type: 'submit' }, '제출')));
    return form;
  }

  // term / num
  const input = h('input', {
    name: 'a', type: 'text', autocomplete: 'off', spellcheck: 'false',
    inputmode: q.t === 'num' ? 'decimal' : null, placeholder: q.t === 'num' ? '숫자' : '답', disabled: locked, 'aria-label': '답',
  });
  if (locked) input.value = p.ans;
  const row = h('div', { class: 'inline' }, input, q.u ? h('span', { class: 'unit' }, q.u) : null);
  form.append(row);
  if (!locked) form.append(h('div', { class: 'actions' }, h('button', { class: 'btn primary', type: 'submit' }, '제출')));
  return form;
}

function check(q, ans) {
  switch (q.t) {
    case 'ox': return ans === q.a;
    case 'mc': return ans.length === q.a.length && q.a.every((i) => ans.includes(i));
    case 'term': return q.a.some((a) => norm(a) === norm(ans));
    case 'num': {
      const x = parseFloat(String(ans).replace(/[,\s원%$]/g, '').replace(/^−/, '-'));
      return Number.isFinite(x) && Math.abs(x - q.a) <= (q.tol || 1e-9);
    }
    default: return null;
  }
}

function submit(q, form, oxValue) {
  let ans;
  if (q.t === 'ox') ans = oxValue;
  else if (q.t === 'mc') {
    ans = [...form.querySelectorAll('input[name=o]:checked')].map((i) => +i.value);
    if (!ans.length) return;
  } else {
    ans = form.elements.a.value.trim();
    if (!ans) return;
  }
  const p = { ans, ok: check(q, ans) };
  state.progress[q.id] = p;
  store.set('quiz.progress', state.progress);
  if (p.ok === false) addMiss(q);
  renderAll();
  if (q.t === 'essay' && aiReady()) grade(q);
  $('#after')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function addMiss(q) {
  state.miss[q.id] = (state.miss[q.id] || 0) + 1;
  store.set('quiz.miss', state.miss);
}

function retry(q) {
  delete state.progress[q.id];
  delete state.chats[q.id];
  store.set('quiz.progress', state.progress);
  renderAll();
  $('#question').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function answerText(q) {
  switch (q.t) {
    case 'ox': return q.a ? 'O' : 'X';
    case 'mc': return q.a.map((i) => i + 1).join(', ');
    case 'term': return q.a[0];
    case 'num': return fmtNum(q.a) + (q.u ? ' ' + q.u : '');
    default: return '';
  }
}

function userAnswerText(q, p) {
  switch (q.t) {
    case 'ox': return p.ans ? 'O' : 'X';
    case 'mc': return p.ans.map((i) => i + 1).join(', ');
    default: return String(p.ans);
  }
}

function renderAfter(q, p) {
  const after = $('#after');
  const parts = [];

  if (q.t !== 'essay') {
    parts.push(h('div', { class: 'verdict ' + (p.ok ? 'ok' : 'ng') },
      h('strong', {}, p.ok ? '정답' : '오답'),
      h('span', {}, `정답: ${answerText(q)}`)));
    parts.push(h('section', { class: 'card sub' }, h('h3', {}, '해설'), h('div', { class: 'exp', html: q.e })));
  } else {
    parts.push(gradeCard(q, p));
    parts.push(h('section', { class: 'card sub' },
      h('h3', {}, '모범답안'), h('div', { class: 'exp', html: q.m }),
      h('h3', {}, '채점 기준'), h('ul', { class: 'rubric' }, q.r.map((r) => h('li', {}, r)))));
  }
  parts.push(chatCard(q, p));
  parts.push(h('div', { class: 'actions' }, h('button', { class: 'btn ghost sm', onclick: () => retry(q) }, '다시 풀기')));
  after.replaceChildren(...parts);
  math(after);
}

// ───────── essay grading ─────────
function gradeCard(q, p) {
  const card = h('section', { class: 'card sub grade', id: 'grade' });
  const g = p.grade;
  if (p.grading) {
    card.append(h('h3', {}, '채점'), h('p', { class: 'muted' }, '채점 중…'));
  } else if (g) {
    card.append(
      h('div', { class: 'score' }, h('span', { class: 'big' }, String(g.score)), h('span', { class: 'muted' }, ` / ${g.max}`), h('span', { class: 'chip' }, g.verdict)),
      g.good.length ? h('div', {}, h('h4', {}, '잘한 점'), h('ul', {}, g.good.map((x) => h('li', {}, x)))) : null,
      g.missing.length ? h('div', {}, h('h4', {}, '보완할 점'), h('ul', {}, g.missing.map((x) => h('li', {}, x)))) : null,
      h('p', { class: 'fb' }, g.feedback),
      h('div', { class: 'actions' }, h('button', { class: 'btn ghost sm', onclick: () => grade(q) }, '다시 채점')));
  } else {
    const hasKey = aiReady();
    card.append(
      h('h3', {}, '채점'),
      h('p', { class: 'muted' }, p.gradeError || (hasKey ? '' : '채점 보류 · API 키 필요')),
      h('div', { class: 'actions' },
        p.gradeError ? h('button', { class: 'btn ghost sm', onclick: openSettings }, 'API 키 변경') : null,
        hasKey ? h('button', { class: 'btn primary sm', onclick: () => grade(q) }, '채점') : h('button', { class: 'btn ghost sm', onclick: openSettings }, 'API 키 입력')));
  }
  return card;
}

const GRADE_SCHEMA = {
  type: 'object',
  properties: {
    score: { type: 'integer', description: '0–10점' },
    max: { type: 'integer', description: '항상 10' },
    verdict: { type: 'string', enum: ['우수', '양호', '보통', '미흡'] },
    good: { type: 'array', items: { type: 'string' } },
    missing: { type: 'array', items: { type: 'string' } },
    feedback: { type: 'string' },
  },
  required: ['score', 'max', 'verdict', 'good', 'missing', 'feedback'],
  additionalProperties: false,
};

async function grade(q) {
  const p = state.progress[q.id];
  if (!p || !aiReady()) return;
  p.grading = true; delete p.gradeError;
  rerenderIfCurrent(q);
  try {
    const system = '너는 대학교 경제학개론(맨큐) 조교다. 학생의 논술형 답안을 모범답안과 채점 기준에 비추어 10점 만점으로 엄격하지만 공정하게 채점한다. 모범답안과 표현이 달라도 경제학적으로 맞으면 인정한다. 모든 문장은 한국어로, 간결하게 쓴다.';
    const user = `[문제]\n${stripTags(q.q)}\n\n[모범답안]\n${stripTags(q.m)}\n\n[채점 기준]\n${q.r.map((r, i) => `${i + 1}. ${r}`).join('\n')}${q.open ? '\n(정답이 하나로 정해지지 않은 토론형 문제. 논리와 개념 활용을 평가)' : ''}\n\n[학생 답안]\n${p.ans}`;
    let g;
    if (provider() === 'gemini') {
      g = await gemini.generateJSON({ key: getGKey(), model: getGModel(), system, user, schema: GRADE_SCHEMA });
    } else {
    const client = await getClient();
    const res = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 8000,
      system,
      messages: [{ role: 'user', content: user }],
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: GRADE_SCHEMA } },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    });
    if (res.stop_reason === 'refusal') throw new Error('채점할 수 없는 답안입니다.');
    const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    g = JSON.parse(text);
    }
    g.max = 10;
    for (const k of ['good', 'missing']) if (!Array.isArray(g[k])) g[k] = [];
    g.score = Math.round(Number(g.score) || 0);
    g.feedback = String(g.feedback || '');
    g.verdict = String(g.verdict || '');
    g.score = Math.max(0, Math.min(10, g.score));
    p.grade = g;
    if (g.score < 6) addMiss(q);
  } catch (err) {
    p.gradeError = errMsg(err);
  } finally {
    p.grading = false;
    store.set('quiz.progress', state.progress);
    rerenderIfCurrent(q);
  }
}

function rerenderIfCurrent(q) {
  if (state.list[state.idx]?.id !== q.id) return;
  const old = $('#grade');
  if (!old) return;
  const card = gradeCard(q, state.progress[q.id]);
  old.replaceWith(card);
  math(card);
}

// ───────── chat ─────────
function chatCard(q, p) {
  const hist = (state.chats[q.id] ||= []);
  const log = h('div', { class: 'chat-log', id: 'chatlog' }, hist.map((m) => bubble(m.role, m.content)));
  const ta = h('textarea', { rows: 2, placeholder: '질문 입력', 'aria-label': 'AI에게 질문' });
  const send = h('button', { class: 'btn primary sm', type: 'submit' }, '보내기');
  const form = h('form', {
    class: 'chat-form',
    onsubmit: (e) => { e.preventDefault(); ask(q, p, ta, send, log); },
  }, ta, send);
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); }
  });
  const hasKey = aiReady();
  return h('section', { class: 'card sub chat' },
    h('h3', {}, 'AI에게 질문', hasKey ? h('span', { class: 'ai-name' }, aiName()) : null),
    log,
    hasKey ? form : h('div', { class: 'actions' }, h('span', { class: 'muted' }, 'API 키 필요'), h('button', { class: 'btn ghost sm', onclick: openSettings }, 'API 키 입력')));
}

function bubble(role, text) {
  const el = h('div', { class: 'msg ' + role });
  if (role === 'assistant') { el.innerHTML = md(text); math(el); } else el.textContent = text;
  return el;
}

function chatSystem(q, p) {
  const ctx = q.t === 'essay'
    ? `[모범답안]\n${stripTags(q.m)}\n[채점 기준]\n${q.r.join(' / ')}${p.grade ? `\n[AI 채점 결과] ${p.grade.score}/10 · ${p.grade.feedback}` : ''}`
    : `[선택지]\n${q.o ? q.o.map((o, i) => `${i + 1}. ${stripTags(o)}`).join('\n') : '(없음)'}\n[정답] ${answerText(q)}\n[학생 정오] ${p.ok ? '정답' : '오답'}\n[해설]\n${stripTags(q.e)}`;
  return `너는 대학교 경제학개론(맨큐의 경제학, 13·14·15·21·23·24·25장) 조교다. 학생이 방금 푼 문제에 대해 질문한다. 한국어로 간결하고 정확하게 답하고, 필요할 때만 짧은 예시나 계산 과정을 보여준다. 수식은 \\( \\) 로 감싼 LaTeX로 쓴다. 군더더기 인사말은 쓰지 않는다.\n\n[문제] (${q.c}장 ${CHAPTERS[q.c]}, ${TYPE[q.t]}, ${LEVEL[q.l]})\n${stripTags(q.q)}\n${q.img ? '(문제에는 강의자료 그래프가 함께 제시됨)\n' : ''}\n[학생 답] ${userAnswerText(q, p)}\n${ctx}`;
}

async function ask(q, p, ta, send, log) {
  const text = ta.value.trim();
  if (!text || send.disabled) return;
  const hist = (state.chats[q.id] ||= []);
  hist.push({ role: 'user', content: text });
  log.append(bubble('user', text));
  ta.value = '';
  send.disabled = true;
  const out = h('div', { class: 'msg assistant pending' }, '…');
  log.append(out);
  out.scrollIntoView({ block: 'nearest' });
  try {
    let reply;
    if (provider() === 'gemini') {
      const r = await gemini.streamText({
        key: getGKey(), model: getGModel(), system: chatSystem(q, p),
        messages: hist.map((m) => ({ role: m.role, content: m.content })),
        onText: (snap) => { out.classList.remove('pending'); out.innerHTML = md(snap); },
      });
      reply = r.text || (r.finish === 'SAFETY' || r.finish === 'BLOCKED' ? '답변할 수 없는 질문입니다.' : r.finish === 'MAX_TOKENS' ? '답변이 길이 제한에 걸렸습니다.' : '');
    } else {
    const client = await getClient();
    const stream = client.beta.messages.stream({
      model: MODEL,
      max_tokens: 4000,
      system: chatSystem(q, p),
      messages: hist.map((m) => ({ role: m.role, content: m.content })),
      output_config: { effort: 'low' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    });
    stream.on('text', (_d, snap) => { out.classList.remove('pending'); out.innerHTML = md(snap); });
    const final = await stream.finalMessage();
    reply = final.content.filter((b) => b.type === 'text').map((b) => b.text).join('')
      || (final.stop_reason === 'refusal' ? '답변할 수 없는 질문입니다.' : '');
    }
    hist.push({ role: 'assistant', content: reply });
    out.classList.remove('pending');
    out.innerHTML = md(reply);
    math(out);
  } catch (err) {
    hist.pop();
    out.classList.remove('pending');
    out.classList.add('error');
    out.replaceChildren(errMsg(err), ' ', h('button', { class: 'link', onclick: openSettings }, 'API 키 변경'));
  } finally {
    send.disabled = false;
  }
}

// ───────── SDK ─────────
let sdk = null;
let clientCache = { key: null, client: null };
async function getClient() {
  if (!sdk) sdk = (await import(SDK_URL)).default;
  const key = getKey();
  if (!key) throw new Error('API 키가 없습니다.');
  if (clientCache.key !== key) clientCache = { key, client: new sdk({ apiKey: key, dangerouslyAllowBrowser: true }) };
  return clientCache.client;
}

function errMsg(err) {
  if (err instanceof gemini.GeminiError) {
    if (err.status === 0) return '네트워크 오류';
    if (err.status === 400 && /key/i.test(err.message)) return 'Gemini API 키가 올바르지 않습니다.';
    if (err.status === 403) return '이 Gemini 키로는 사용할 수 없습니다.';
    if (err.status === 404) return '모델을 찾을 수 없습니다. 설정에서 모델 목록을 다시 불러오세요.';
    if (err.status === 429) return '요청이 많거나 무료 한도를 넘었습니다. 잠시 후 다시 시도하세요.';
    return `오류 ${err.status}: ${err.message}`;
  }
  const A = sdk;
  if (A) {
    if (err instanceof A.AuthenticationError) return 'API 키가 올바르지 않습니다.';
    if (err instanceof A.PermissionDeniedError) return '이 키로는 해당 모델을 사용할 수 없습니다.';
    if (err instanceof A.RateLimitError) return '요청이 많습니다. 잠시 후 다시 시도하세요.';
    if (err instanceof A.APIConnectionError) return '네트워크 오류';
    if (err instanceof A.APIError) return `오류 ${err.status ?? ''}: ${err.message}`;
  }
  return err?.message || '오류';
}

// ───────── settings ─────────
let draftProvider = 'claude';

function setProv(v) {
  draftProvider = v;
  for (const b of document.querySelectorAll('#prov-seg .seg-btn')) {
    const on = b.dataset.v === v;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  $('#claude-box').hidden = v !== 'claude';
  $('#gemini-box').hidden = v !== 'gemini';
}

function fillModels(models, selected) {
  const sel = $('#gmodel');
  sel.replaceChildren(...models.map((m) => h('option', { value: m.id, selected: m.id === selected }, m.id)));
  if (selected && !models.some((m) => m.id === selected)) sel.prepend(h('option', { value: selected, selected: true }, selected));
  if (!sel.options.length) sel.append(h('option', { value: '' }, '목록 불러오기를 누르세요'));
}

async function loadModels() {
  const key = $('#gkey-input').value.trim();
  const st = $('#gmodel-state');
  if (!key) { st.textContent = 'Gemini API 키를 먼저 입력하세요'; return; }
  st.textContent = '불러오는 중…';
  try {
    const models = await gemini.listModels(key);
    if (!models.length) { st.textContent = '사용할 수 있는 모델이 없습니다'; return; }
    const cur = $('#gmodel').value;
    fillModels(models, models.some((m) => m.id === cur) ? cur : gemini.pickDefault(models));
    store.set('quiz.gmodels', models);
    st.textContent = `${models.length}개`;
  } catch (err) {
    st.textContent = errMsg(err);
  }
}

// 키 확인: 잘못된 키면 오류 메시지, 정상(또는 네트워크 문제로 확인 불가)이면 ''
async function verifyClaude(key) {
  try {
    if (!sdk) sdk = (await import(SDK_URL)).default;
    await new sdk({ apiKey: key, dangerouslyAllowBrowser: true }).models.list({ limit: 1 });
    return '';
  } catch (err) {
    if (sdk && (err instanceof sdk.AuthenticationError || err instanceof sdk.PermissionDeniedError)) return errMsg(err);
    return '';
  }
}

function setSaveState(t, bad) {
  const el = $('#save-state');
  el.textContent = t;
  el.classList.toggle('bad', !!bad);
}

function openSettings() {
  setSaveState('');
  for (const i of document.querySelectorAll('#settings input[type=text].key')) i.type = 'password';
  for (const b of document.querySelectorAll('.reveal')) b.textContent = '보기';
  $('#key-input').value = getKey();
  $('#gkey-input').value = getGKey();
  fillModels(store.get('quiz.gmodels', []), getGModel());
  $('#gmodel-state').textContent = '';
  setProv(provider());
  $('#settings').showModal();
}

function initSettings() {
  $('#open-settings').addEventListener('click', openSettings);
  for (const b of document.querySelectorAll('#prov-seg .seg-btn')) b.addEventListener('click', () => setProv(b.dataset.v));
  $('#gmodel-load').addEventListener('click', loadModels);
  for (const btn of document.querySelectorAll('.reveal')) btn.addEventListener('click', () => {
    const i = $('#' + btn.dataset.for);
    i.type = i.type === 'password' ? 'text' : 'password';
    btn.textContent = i.type === 'password' ? '보기' : '숨기기';
  });
  $('#key-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = $('#key-input').value.trim();
    const g = $('#gkey-input').value.trim();
    const save = $('#key-form button[type=submit]');
    save.disabled = true;
    setSaveState('키 확인 중…');
    try {
      if (draftProvider === 'claude') {
        if (!v) { setSaveState('Anthropic API 키를 입력하세요', true); return; }
        if (v !== getKey()) {
          const bad = await verifyClaude(v);
          if (bad) { setSaveState(bad, true); $('#key-input').focus(); return; }
        }
      } else {
        if (!g) { setSaveState('Gemini API 키를 입력하세요', true); return; }
        if (g !== getGKey() || !$('#gmodel').value) {
          try {
            const models = await gemini.listModels(g);
            if (!models.length) { setSaveState('이 키로 쓸 수 있는 모델이 없습니다', true); return; }
            const cur = $('#gmodel').value;
            fillModels(models, models.some((m) => m.id === cur) ? cur : gemini.pickDefault(models));
            store.set('quiz.gmodels', models);
          } catch (err) {
            if (!(err instanceof gemini.GeminiError) || err.status !== 0) { setSaveState(errMsg(err), true); $('#gkey-input').focus(); return; }
          }
        }
        if (!$('#gmodel').value) { setSaveState('모델을 고르세요', true); return; }
      }
      if (v) store.set('quiz.key', v); else store.del('quiz.key');
      if (g) store.set('quiz.gkey', g); else store.del('quiz.gkey');
      const m = $('#gmodel').value;
      if (m) store.set('quiz.gmodel', m);
      store.set('quiz.provider', draftProvider);
      $('#settings').close();
      renderAll();
    } finally {
      save.disabled = false;
      if ($('#save-state').textContent === '키 확인 중…') setSaveState('');
    }
  });
  $('#key-clear').addEventListener('click', () => {
    if (draftProvider === 'gemini') { store.del('quiz.gkey'); store.del('quiz.gmodel'); store.del('quiz.gmodels'); $('#gkey-input').value = ''; fillModels([], ''); }
    else { store.del('quiz.key'); $('#key-input').value = ''; }
    renderAll();
  });
  $('#key-close').addEventListener('click', () => $('#settings').close());
  $('#progress-clear').addEventListener('click', () => {
    if (!confirm('모든 풀이 기록을 지울까요?')) return;
    state.progress = {}; state.chats = {};
    store.del('quiz.progress');
    $('#settings').close();
    renderAll();
  });
}

// ───────── nav ─────────
function go(d) {
  const n = state.idx + d;
  if (n < 0 || n >= state.list.length) return;
  state.idx = n;
  renderAll();
  window.scrollTo({ top: $('#question').offsetTop - 70, behavior: 'smooth' });
}

function renderNav() {
  $('#prev').disabled = state.idx <= 0;
  $('#next').disabled = state.idx >= state.list.length - 1;
}

function renderAll() {
  renderFilters();
  renderStats();
  renderGrid();
  renderQuestion();
  renderNav();
  $('#key-dot').classList.toggle('on', aiReady());
}

function init() {
  // 이전 기록의 오답을 오답 횟수에 반영 (최초 1회)
  for (const q of QUESTIONS) if (isWrong(q) && !state.miss[q.id]) state.miss[q.id] = 1;
  store.set('quiz.miss', state.miss);
  applyFilter();
  initSettings();
  $('#prev').addEventListener('click', () => go(-1));
  $('#next').addEventListener('click', () => go(1));
  $('#shuffle').addEventListener('click', () => {
    if (!state.list.length) return;
    state.idx = Math.floor(Math.random() * state.list.length);
    renderAll();
  });
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, dialog')) return;
    if (e.key === 'ArrowRight') go(1);
    if (e.key === 'ArrowLeft') go(-1);
  });
  renderAll();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
// KaTeX auto-render는 defer로 로드되므로 로드 후 한 번 더 렌더
window.addEventListener('load', () => { math($('#question')); const a = $('#after'); if (a) math(a); });

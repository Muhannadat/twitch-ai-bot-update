// منطق البوت: اتصال تويتش + ردود الذكاء الاصطناعي + الأوامر.
// البوت يرد عندما يُخاطَب. الاستثناء الوحيد: «المشاركة التلقائية» وهي اختيارية ومطفية افتراضيًا.
const { EventEmitter } = require('events');
const { Moderation } = require('./moderation');
const { MemoryStore } = require('./memory');
const { DIALECT_GUIDE } = require('./dialect');

const DEFAULT_MODELS = {
  gemini: 'gemini-3.6-flash',
  claude: 'claude-haiku-4-5-20251001',
  deepseek: 'deepseek-flash',
  openai: 'gpt-5-mini'
};

// الذاكرة تحفظ 1000 رسالة للشات و500 لكل شخص (memory.js). مع كل رد نرسل للذكاء الاصطناعي الأحدث منها
// والقديم اللي له علاقة بالسؤال، بحدود تخلي الرد سريع والتكلفة قليلة
// سياق كثير يشتت الموديل فيرد بكلام مفكك، فنرسل القليل المفيد فقط (الذاكرة نفسها تبقى كاملة)
const PROMPT_CHAT = { items: 20, chars: 1800 };     // آخر كلام الشات
const PROMPT_PERSON = { items: 8, chars: 1200 };    // كلام نفس الشخص السابق
const PROMPT_RELATED = { items: 3, chars: 600 };    // رسائل قديمة لها علاقة بالسؤال
const LINE_MAX = 200;
// بوتات معروفة: رسائلها تكرار وإعلانات، فما نحفظها في الذاكرة
const IGNORED_BOTS = new Set(['nightbot', 'streamelements', 'streamlabs', 'moobot', 'fossabot', 'wizebot', 'soundalerts', 'sery_bot', 'botrixoficial', 'kofistreambot', 'pokemoncommunitygame']);
const AI_TIMEOUT_MS = 60000;      // الردود الطويلة تأخذ وقتًا أكثر من القصيرة
const MAX_REPLY_TOKENS = 2000;    // حد الرد من الموديل (يكفي ~3000 حرف عربي)
const TWITCH_MAX = 450;           // حد رسالة تويتش 500، نترك هامش
const MAX_CHUNKS = 8;             // أقصى عدد رسائل للرد الواحد حتى ما يغرق الشات
const CHUNK_GAP_MS = 1500;        // فاصل بين رسائل الرد الواحد
const GLOBAL_AI_GAP_MS = 1500;

function cleanToken(raw) {
  // يشيل المسافات وأي # زائدة ويضمن البادئة oauth:
  const t = String(raw || '').trim().replace(/^oauth:/i, '').replace(/^#+/, '').trim();
  return t ? `oauth:${t}` : '';
}

function parseChannels(raw) {
  return String(raw || '')
    .split(/[,،\s]+/)
    .map(c => c.trim().replace(/^#/, '').toLowerCase())
    .filter(Boolean);
}

function trimForTwitch(text) {
  const clean = String(text || '').replace(/\s*\n+\s*/g, ' ').trim();
  return clean.length > 450 ? clean.slice(0, 447) + '...' : clean;
}

const flatten = (text) => String(text || '').replace(/\s*\n+\s*/g, ' ').trim();

// يقسّم الرد الطويل إلى رسائل تويتش عند أقرب نهاية جملة (أو مسافة)، بحد أعلى MAX_CHUNKS
function splitForTwitch(text, max = TWITCH_MAX) {
  const out = [];
  let rest = flatten(text);
  while (rest.length > max && out.length < MAX_CHUNKS - 1) {
    const win = rest.slice(0, max + 1);
    const sentenceEnd = Math.max(win.lastIndexOf('. '), win.lastIndexOf('؟ '), win.lastIndexOf('! '));
    const space = win.lastIndexOf(' ');
    const cut = sentenceEnd > max / 2 ? sentenceEnd + 1 : (space > 0 ? space : max);
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest.length > max ? rest.slice(0, max - 3) + '...' : rest);
  return out;
}

function pickRandom(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

// ---------- اسم البوت الثابت: يرد إذا أحد كتب اسمه بدون منشن ----------
// نوحّد الكتابة حتى تتطابق «أحمد» و«احمد»، و«ى» و«ي»، و«ة» و«ه»، ونشيل التشكيل والتطويل
function normalizeName(text) {
  return String(text || '')
    .normalize('NFKC')
    .replace(/[\p{Cf}͏]/gu, '') // محارف مخفية: اتجاه النص، وما تضيفه بعض برامج الشات لتكرار الرسالة
    .replace(/[ؐ-ًؚ-ٰٟۖ-ۭـ]/g, '') // التشكيل والتطويل
    .replace(/[إأآٱ]/g, 'ا')
    .replace(/[ىی]/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ک/g, 'ك')
    .toLowerCase();
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// نمط الاسم: كل حرف يقبل التكرار حتى تطابق «نوفا» كتابة مثل «نوفاااا» و«نووفا»
function namePattern(name) {
  const key = normalizeName(name).trim().replace(/(\p{L})\1+/gu, '$1');
  let out = '';
  for (const ch of key) {
    if (/\s/.test(ch)) { if (!out.endsWith('\\s+')) out += '\\s+'; }
    else if (/\p{L}/u.test(ch)) out += escapeRegExp(ch) + '+';
    else out += escapeRegExp(ch);
  }
  return out;
}

// الأسماء مفصولة بفاصلة: «نوفا, nova»
function parseNames(raw) {
  const out = [];
  const keys = new Set();
  for (const part of String(raw || '').split(/[,،\n]+/)) {
    const name = part.trim().replace(/^@+/, '').trim();
    // حرف واحد يطابق كل شيء تقريبًا، فنشترط حرفين على الأقل
    if (normalizeName(name).replace(/[\s\p{P}\p{S}]/gu, '').length < 2) continue;
    const key = namePattern(name);
    if (!keys.has(key)) { keys.add(key); out.push(name); }
  }
  return out.slice(0, 5);
}

// الاسم لازم يكون كلمة مستقلة: «نوفا» تطابق «نوفا وش رايك» و«يا نوفا» و«يانوفا» و«شكرًا نوفا!»
// ولا تطابق «نوفاتي» ولا منشن لحساب ثاني مثل @nova
function buildNameMatcher(names) {
  const alts = [...new Set(names.map(namePattern).filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!alts.length) return null;
  return new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_@])(?:ي+ا+)?(?:${alts.join('|')})(?![\\p{L}\\p{M}\\p{N}_])`, 'u');
}

// ---------- الذاكرة: تجهيز السياق اللي ينرسل مع كل سؤال ----------
function formatAgo(ms) {
  const min = Math.round(ms / 60000);
  if (min < 60) return `قبل ${min} دقيقة`;
  const h = Math.round(min / 60);
  if (h < 24) return `قبل ${h} ساعة`;
  const d = Math.round(h / 24);
  return d === 1 ? 'أمس' : `قبل ${d} يوم`;
}

// كلمات شائعة ما تفيد في البحث عن رسائل قديمة لها علاقة بالسؤال
const STOP_WORDS = new Set((
  'انا انت انتي انتم احنا نحن هو هي هم هذا هذي هذه هاذا هاذي ذلك تلك اللي الي الذي التي وش ايش شو شنو كيف ليش ليه متي وين مين منو ' +
  'علي على في من الى عن مع عند عندي عندك عنده لك لي له لها لهم بس بعد قبل يعني والله ولله ما لا لم لن اي ايه ايوه اوك اوكي كان كانت يكون تكون ' +
  'صار صارت عشان علشان لان لانه كذا كذي هنا هناك لما اذا لو ثم او ام قد لقد كل كله بعض حتي غير مره مرا زين طيب تمام حلو هلا اهلا مرحبا ' +
  'السلام عليكم سلام شكرا ياخي اخوي يخي الحين توه دحين ذحين الان اليوم امس بكره شي شيء اشياء واجد مرره جدا كثير قليل اكثر اقل نفس ' +
  'حق حقي حقك ابي ابغي ابغا تبي تبغي يبي يبغي ودي نبي قال قلت يقول تقول اقول وانت وانا لكن هل الا انه انها اني انك عليه عليها فيه فيها ' +
  'منه منها عنه عنها معه معها لين عاد تري ترا لول بوت تذكر ' +
  'the and you your are for what this that with have has had not but can how why who was were will would just like lol lmao yes yeah ' +
  'its dont about from they them there then than when where which she him her his our out get got too very really okay bot'
).split(' '));

// يشيل لاحقة من آخر الكلمة بشرط يبقى منها 3 حروف على الأقل
function stripSuffix(w, re) {
  const m = w.match(re);
  return m && w.length - m[0].length >= 3 ? w.slice(0, w.length - m[0].length) : null;
}

// كلمات البحث بشكل مبسّط: «كلبي» و«كلبها» = «كلب»، «سيارتي» و«السيارة» = «سيار»، «اسمه» = «اسم»
function keywords(text, extraStop) {
  const out = new Set();
  for (let w of normalizeName(text).split(/[^\p{L}\p{N}]+/u)) {
    w = w.replace(/(\p{L})\1{2,}/gu, '$1'); // هههههه / نوفاااا
    if (w.length < 3 || STOP_WORDS.has(w)) continue;
    if (w.length >= 6 && /^(وال|بال|فال|كال)/.test(w)) w = w.slice(3);
    else if (w.length >= 5 && /^(ال|لل)/.test(w)) w = w.slice(2);
    w = stripSuffix(w, /ت(ي|ك|ه|ها|نا|هم|كم)$/) || stripSuffix(w, /(ها|هم|كم|نا)$/) || stripSuffix(w, /[يهك]$/) || w;
    if (w.length < 3 || STOP_WORDS.has(w) || (extraStop && extraStop.has(w))) continue;
    out.add(w);
  }
  return out;
}

// أقرب الرسائل القديمة للسؤال: الكلمات المشتركة، والكلمة النادرة أثقل من الشائعة
function pickRelated(question, candidates, limit, extraStop) {
  const q = keywords(question, extraStop);
  if (!q.size || !candidates.length) return [];
  const sets = candidates.map((c) => keywords(`${c.text} ${c.reply || ''}`, extraStop));
  const df = new Map();
  for (const set of sets) for (const w of set) if (q.has(w)) df.set(w, (df.get(w) || 0) + 1);
  const scored = [];
  sets.forEach((set, i) => {
    let score = 0;
    for (const w of q) if (set.has(w)) score += Math.log(1 + candidates.length / df.get(w));
    if (score > 0) scored.push({ c: candidates[i], score });
  });
  scored.sort((a, b) => b.score - a.score || b.c.time - a.c.time);
  return scored.slice(0, limit).map((x) => x.c).sort((a, b) => a.time - b.time);
}

// يأخذ الأحدث من آخر القائمة لين يوصل حد العدد أو الحروف، ويرجعها بترتيبها
function takeLast(lines, { items, chars }) {
  const out = [];
  let used = 0;
  for (let i = lines.length - 1; i >= 0 && out.length < items; i--) {
    if (used + lines[i].length > chars && out.length) break;
    used += lines[i].length;
    out.push(lines[i]);
  }
  return out.reverse();
}

// نعرّف الذكاء الاصطناعي باسمه حتى يعرف أن المشاهد يكلمه هو، ويجاوب صح لو أحد سأله عن اسمه
function personalityWithName(personality, names) {
  if (!names.length) return personality;
  const others = names.length > 1 ? ` وينادونك أيضًا: ${names.slice(1).join('، ')}.` : '';
  return `${String(personality || '').trim()}\n\nاسمك في الشات: ${names[0]}.${others} إذا أحد كتب اسمك في رسالته فهو يكلمك أنت.`.trim();
}

// يوقف العميل نهائيًا: لا إعادة اتصال تلقائية ولا اتصال مؤجل قيد الانتظار
function killClient(c) {
  if (!c) return Promise.resolve();
  c.reconnect = false;
  c.connect = () => Promise.reject(new Error('أُوقف البوت'));
  return Promise.resolve().then(() => c.disconnect()).catch(() => { /* غير متصل أصلًا */ });
}

class TwitchBot extends EventEmitter {
  /**
   * @param {object} deps  createClient(opts) و fetchImpl لتسهيل الاختبار
   */
  constructor(deps = {}) {
    super();
    this.createClient = deps.createClient || ((opts) => new (require('tmi.js').Client)(opts));
    this.fetchImpl = deps.fetchImpl || ((...a) => fetch(...a));
    this.client = null;
    this.running = false;
    this.config = null;
    this.store = deps.memoryStore || new MemoryStore({ log: (level, text) => this.log(level, text) }); // ذاكرة الشات والأشخاص
    this.seen = new Set();         // مشاهدون سبق الترحيب بهم
    this.userLastAi = new Map();   // مستخدم -> آخر استدعاء AI
    this.lastAiAt = 0;
    this.rand = deps.rand || Math.random;
    this.autoTimer = null;         // مؤقت المشاركة التلقائية
    this.recentChat = [];          // آخر رسائل المشاهدين في القناة الأولى
    this.humanSince = 0;           // عدد رسائل المشاهدين بعد آخر مشاركة من البوت
    this.autoSent = [];            // آخر مشاركات البوت التلقائية (لتجنب التكرار)
    this.moderation = new Moderation({ log: (level, text) => this.log(level, text) });
  }

  log(level, text, meta) {
    this.emit('log', { level, text, meta, time: Date.now() });
  }

  setStatus(status) {
    this.emit('status', status);
  }

  validate(cfg) {
    const errors = [];
    if (!cfg.username || !cfg.username.trim()) errors.push('اكتب اسم حساب البوت');
    if (!cleanToken(cfg.token)) errors.push('الصق توكن تويتش (OAuth)');
    if (!parseChannels(cfg.channels).length) errors.push('اكتب اسم قناة واحدة على الأقل');
    if (cfg.provider !== 'none' && !cfg.apiKey) errors.push('الصق مفتاح الـ API أو اختر "بدون ذكاء اصطناعي"');
    return errors;
  }

  async start(cfg) {
    if (this.running) return;
    const errors = this.validate(cfg);
    if (errors.length) {
      this.log('error', errors.join(' — '));
      this.setStatus('error');
      return { ok: false, errors };
    }

    const names = cfg.provider === 'none' ? [] : parseNames(cfg.nickname);
    this.config = {
      ...cfg,
      username: cfg.username.trim().toLowerCase(),
      token: cleanToken(cfg.token),
      channelList: parseChannels(cfg.channels),
      cooldownMs: Math.max(0, Number(cfg.cooldownSec ?? 8)) * 1000,
      commands: { ...(cfg.commands || {}) },
      names,
      nameRe: buildNameMatcher(names),
      personality: `${personalityWithName(cfg.personality, names)}\n\n${DIALECT_GUIDE}`
    };

    // الذاكرة المحفوظة من الجلسات السابقة
    if (cfg.memoryFile) this.store.setFile(cfg.memoryFile);
    this.store.load();
    this.store.clearChats(); // كل تشغيل = بث جديد بذاكرة شات فارغة
    this.sessionStart = this.store.now(); // كلام الأشخاص قبل هذا الوقت يعتبر من بثوث سابقة

    const m = cfg.moderation;
    this.moderation.configure(m && m.enabled && m.api && m.userId
      ? { api: m.api, userId: String(m.userId), login: String(m.login || '').toLowerCase(), botName: this.config.username, allowed: m.allowed || [] }
      : null);

    this.setStatus('connecting');
    this.client = this.createClient({
      options: { debug: false },
      connection: { reconnect: true, secure: true },
      identity: { username: this.config.username, password: this.config.token },
      channels: [...this.config.channelList] // tmi.js يعدّل المصفوفة بإضافة # لكل اسم، فنعطيه نسخة
    });

    const client = this.client;
    client.on('message', (channel, tags, message, self) => {
      if (this.client !== client) return; // عميل قديم أُوقف
      this.handleMessage(channel, tags, message, self).catch(err => {
        this.log('error', `خطأ غير متوقع: ${err.message}`);
      });
    });
    client.on('connected', () => {
      if (this.client !== client) return;
      this.running = true;
      this.setStatus('running');
      // LRI/PDI تعزل أسماء القنوات اللاتينية عن النص العربي حتى لا يختل ترتيب السطر
      this.log('ok', `تم الاتصال وانضم البوت إلى: \u2066${this.config.channelList.join(', ')}\u2069`);
      if (this.config.names.length) {
        this.log('info', `اسم البوت الثابت: يرد إذا أحد كتب ${this.config.names.map((n) => `\u2068${n}\u2069`).join(' أو ')} بدون منشن`);
      }
      const mem = this.store.stats();
      this.log('info', `ذاكرة البوت: ذاكرة الشات لهذا البث تبدأ فارغة وتنمسح عند الإيقاف، و${mem.users} شخص محفوظين من البثوث السابقة (500 رسالة لكل شخص)`);
      this.scheduleAutoChat();
    });
    client.on('disconnected', (reason) => {
      if (this.client === client && this.running) this.log('warn', `انقطع الاتصال: ${reason || 'سبب غير معروف'}`);
    });
    client.on('notice', (channel, msgid, message) => {
      if (this.client !== client) return;
      this.log('warn', `${channel}: ${message}`);
    });

    try {
      await this.client.connect();
      return { ok: true };
    } catch (err) {
      this.running = false;
      this.setStatus('error');
      const msg = /login|auth/i.test(String(err))
        ? 'فشل تسجيل الدخول: تأكد من اسم الحساب والتوكن (يجب أن يكونا لنفس الحساب)'
        : `تعذر الاتصال بتويتش: ${err}`;
      this.log('error', msg);
      const failed = this.client;
      this.client = null;
      await killClient(failed);
      return { ok: false, errors: [msg] };
    }
  }

  async stop() {
    this.store.clearChats(); // نهاية البث: ذاكرة الشات تنمسح، وذاكرة الأشخاص تبقى
    this.store.saveNow();
    const c = this.client;
    this.running = false;
    this.client = null;
    clearTimeout(this.autoTimer);
    this.autoTimer = null;
    this.recentChat = [];
    this.humanSince = 0;
    this.moderation.configure(null);
    await killClient(c);
    this.setStatus('stopped');
    this.log('info', 'تم إيقاف البوت');
  }

  say(channel, text) {
    if (!this.client || !text) return;
    this.client.say(channel, text).catch(err => this.log('error', `تعذر الإرسال: ${err}`));
    this.log('bot', `${channel} البوت: ${text}`, { channel, user: 'البوت', text });
  }

  // رد طويل: نقسمه لعدة رسائل بفاصل بسيط، وكل رسالة تبدأ بالمنشن حتى يعرف صاحبها
  async sayLong(channel, prefix, text) {
    const head = prefix ? `${prefix} ` : '';
    const parts = splitForTwitch(text, TWITCH_MAX - head.length);
    for (let i = 0; i < parts.length; i++) {
      if (!this.client) return; // أُوقف البوت أثناء الإرسال
      if (i) await new Promise((resolve) => setTimeout(resolve, CHUNK_GAP_MS));
      // نمنع أوامر تويتش (/ و .) من أن تُنفَّذ بحساب البوت إذا بدأت بها الرسالة
      this.say(channel, (head + parts[i]).replace(/^[\/.\\]+/, ''));
    }
  }

  isMod(tags) {
    return Boolean(tags.mod) || (tags.badges && tags.badges.broadcaster === '1');
  }

  // هل الرسالة فيها اسم البوت الثابت؟ أوامر ! لا تُحسب حتى لا نرد على أوامر بوتات ثانية
  calledByName(msg) {
    const re = this.config && this.config.nameRe;
    return Boolean(re) && !msg.startsWith('!') && re.test(normalizeName(msg));
  }

  async handleMessage(channel, tags, message, self) {
    if (self) return;
    const cfg = this.config;
    const username = tags['display-name'] || tags.username;
    const msg = message.trim();
    const lower = msg.toLowerCase();
    this.log('chat', `${channel} ${username}: ${msg}`, { channel, user: username, text: msg });
    if (channel === '#' + cfg.channelList[0] && !msg.startsWith('!')) this.noteChat(username, msg);
    const entries = this.recordMessage(channel, tags, msg);

    // الإشراف: نسجل من تكلم بقناة صاحب البث، وأوامر صاحب القناة المكتوبة
    const own = this.moderation.cfg && channel === '#' + this.moderation.cfg.login;
    if (own) {
      this.moderation.noteChatter(tags);
      if (await this.moderation.handleChat(tags, msg)) return;
    }

    const named = this.calledByName(msg);

    // ترحيب اختياري، ولا يمنع معالجة نفس الرسالة
    if (cfg.welcome && !this.seen.has(tags.username)) {
      this.seen.add(tags.username);
      if (!msg.startsWith('!') && !lower.includes(`@${cfg.username}`) && !named) {
        this.say(channel, `هلا ${username} 👋`);
        return;
      }
    }

    // أوامر ثابتة من الواجهة
    if (cfg.commands[msg]) {
      this.say(channel, cfg.commands[msg]);
      return;
    }

    if (lower === '!اوامر' || lower === '!commands') {
      const names = [...Object.keys(cfg.commands), '!بينج', '!النرد', '!توب8'];
      if (cfg.provider !== 'none') names.push('!اسأل');
      this.say(channel, `الأوامر: ${names.join(' | ')}`);
      return;
    }
    if (lower === '!بينج' || lower === '!ping') {
      this.say(channel, `@${username} شغال ✅`);
      return;
    }
    if (lower === '!النرد' || lower === '!dice') {
      this.say(channel, `🎲 @${username} طلع لك ${Math.floor(Math.random() * 6) + 1}`);
      return;
    }
    if (lower === '!توب8' || lower === '!8ball') {
      this.say(channel, `🎱 @${username} ${pickRandom(['أكيد', 'لا', 'ممكن', 'اسأل مرة ثانية', 'شبه مؤكد', 'ما أظن'])}`);
      return;
    }

    // أوامر المشرفين: إضافة وحذف أوامر
    if (this.isMod(tags) && lower.startsWith('!اضافة ')) {
      const rest = msg.slice('!اضافة '.length).trim();
      const i = rest.indexOf(' ');
      if (i > 0 && rest.startsWith('!')) {
        cfg.commands[rest.slice(0, i)] = rest.slice(i + 1).trim();
        this.emit('commands-changed', { ...cfg.commands });
        this.say(channel, `تمت إضافة الأمر ${rest.slice(0, i)} ✅`);
      } else {
        this.say(channel, 'الصيغة: !اضافة !الأمر الرد');
      }
      return;
    }
    if (this.isMod(tags) && lower.startsWith('!حذف ')) {
      const name = msg.slice('!حذف '.length).trim();
      if (cfg.commands[name]) {
        delete cfg.commands[name];
        this.emit('commands-changed', { ...cfg.commands });
        this.say(channel, `تم حذف الأمر ${name} ✅`);
      } else {
        this.say(channel, 'ما لقيت هذا الأمر');
      }
      return;
    }

    // الذكاء الاصطناعي: !اسأل أو منشن للبوت أو كتابة اسمه الثابت
    if (cfg.provider === 'none') return;
    const direct = lower.startsWith('!اسأل ') || lower.startsWith('!ask ');
    const mentioned = cfg.mention !== false && lower.includes(`@${cfg.username}`);
    if (!direct && !mentioned && !named) return;

    const now = Date.now();
    if (now - this.lastAiAt < GLOBAL_AI_GAP_MS) return;
    if (now - (this.userLastAi.get(tags.username) || 0) < cfg.cooldownMs) return;
    this.lastAiAt = now;
    this.userLastAi.set(tags.username, now);

    let question = direct ? msg.slice(msg.indexOf(' ') + 1).trim() : msg.replace(new RegExp(`@${cfg.username}`, 'ig'), '').trim();
    if (!question) question = 'هلا';
    // لو الرسالة «رد» على رسالة ثانية في تويتش، نعرّف الموديل على أي رسالة يرد حتى ما يخلط
    const parent = String(tags['reply-parent-msg-body'] || '').replace(/\s+/g, ' ').trim();
    if (parent) question += `\n(هو يرد على رسالة ${tags['reply-parent-display-name'] || ''}: «${parent.slice(0, LINE_MAX)}»)`;

    const reply = await this.askAI(channel, username, question, { login: tags.username, entries });
    if (reply) await this.sayLong(channel, `@${username}`, reply);
  }

  // يحفظ رسالة المشاهد في الذاكرة. الأوامر ما تنحفظ إلا سؤال !اسأل
  recordMessage(channel, tags, msg) {
    const login = String(tags.username || '').toLowerCase();
    if (!login || IGNORED_BOTS.has(login) || login === this.config.username) return null;
    let text = msg;
    if (text.startsWith('!')) {
      const ask = text.match(/^!(?:اسأل|ask)\s+([\s\S]+)$/i);
      if (!ask) return null;
      text = ask[1].trim();
    }
    if (!text) return null;
    return this.store.addMessage(channel, login, tags['display-name'] || tags.username, text);
  }

  clearMemory(file) {
    if (file) this.store.setFile(file);
    this.store.clear();
    this.log('info', 'تم مسح ذاكرة البوت');
  }

  // السياق من الذاكرة: آخر كلام الشات + كلام نفس الشخص السابق + رسائل قديمة لها علاقة بالسؤال
  buildPrompt(channel, login, username, question, entries) {
    const now = this.store.now();
    const short = (t, n = LINE_MAX) => {
      const clean = String(t || '').replace(/\s+/g, ' ').trim();
      return clean.length > n ? clean.slice(0, n - 1) + '…' : clean;
    };
    const stamp = (t) => (now - t >= 30 * 60000 ? `(${formatAgo(now - t)}) ` : '');
    const key = (e) => `${e.time}|${e.text}`;
    const chatLine = (e) => `- ${stamp(e.time)}${e.bot ? 'أنت' : e.user}: ${short(e.text)}`;
    const mineLine = (m) => `- ${stamp(m.time)}${username}: ${short(m.text)}${m.reply ? ` ← ردك: ${short(m.reply, 150)}` : ''}`;

    const skipChat = entries && entries.chat;
    const skipMine = entries && entries.mine;
    const chatAll = this.store.chat(channel).filter((e) => e !== skipChat);
    const recentLines = takeLast(chatAll.map(chatLine), PROMPT_CHAT);
    const recent = chatAll.slice(chatAll.length - recentLines.length);
    const seen = new Set(recent.map(key));

    const person = login ? this.store.user(login) : null;
    const since = this.sessionStart || 0;
    const mineAll = person ? person.messages.filter((m) => m !== skipMine) : [];
    const mineNow = mineAll.filter((m) => m.time >= since); // كلامه في هذا البث
    const mineOld = mineAll.filter((m) => m.time < since);  // بثوث سابقة: لا نرسل منها إلا اللي له علاقة بسؤاله
    const mineFresh = mineNow.filter((m) => !seen.has(key(m)));
    const mineLines = takeLast(mineFresh.map(mineLine), PROMPT_PERSON);
    const mine = mineFresh.slice(mineFresh.length - mineLines.length);
    mine.forEach((m) => seen.add(key(m)));

    // الباقي القديم من ذاكرة الشات وذاكرة الشخص: ندوّر فيه عن شيء له علاقة بالسؤال
    const candidates = [];
    for (const e of chatAll.slice(0, chatAll.length - recent.length)) {
      if (!seen.has(key(e))) { seen.add(key(e)); candidates.push({ ...e, line: chatLine(e) }); }
    }
    for (const m of [...mineNow, ...mineOld]) {
      if (!seen.has(key(m))) { seen.add(key(m)); candidates.push({ ...m, line: mineLine(m) }); }
    }
    const botNames = new Set([this.config.username, ...(this.config.names || [])].map((n) => normalizeName(n)));
    const related = pickRelated(question, candidates, PROMPT_RELATED.items, botNames);
    const relatedLines = takeLast(related.filter((c) => c.time >= since).map((c) => c.line), PROMPT_RELATED);
    const oldStreamLines = takeLast(related.filter((c) => c.time < since).map((c) => c.line), PROMPT_RELATED);

    const parts = [];
    if (recentLines.length) parts.push(`آخر كلام في الشات (هذا البث):\n${recentLines.join('\n')}`);
    if (mineLines.length) parts.push(`كلام ${username} في هذا البث:\n${mineLines.join('\n')}`);
    if (relatedLines.length) parts.push(`رسائل سابقة من هذا البث ممكن لها علاقة:\n${relatedLines.join('\n')}`);
    if (oldStreamLines.length) parts.push(`من بثوث سابقة (خلفية فقط، لا تذكرها ولا تتكلم عنها إلا إذا ${username} نفسه ذكرها أو سأل عنها):\n${oldStreamLines.join('\n')}`);
    if (!parts.length) return `${username}: ${question}`;
    return 'هذي ذاكرتك من الشات، خلفية فقط: لا ترد على كلام الناس فيها، ولا تقلّد أسلوبها ولا أسلوب ردودك السابقة، ' +
      'واستفد منها فقط إذا لها علاقة مباشرة بالرسالة، ولا تذكر أنها ذاكرة. ركّز على اللي يصير في هذا البث الحين، ولا تجيب سوالف من بثوث سابقة من نفسك.\n\n' +
      `${parts.join('\n\n')}\n\nالرسالة اللي ترد عليها الحين:\n${username}: ${question}\n\n` +
      'رد على هذه الرسالة فقط، بجملة أو جملتين واضحتين ومترابطتين وتخص كلامه مباشرة (وإذا الموضوع يحتاج شرح أطول اشرحه كامل). ' +
      'لا تغيّر الموضوع ولا تخلط كلام أشخاص ثانيين. نفّذ طلبه مباشرة بدون أي سؤال توضيحي: قصيدة اكتبها، «قل كذا» قله، وإذا ناقصه تفاصيل اختر أنت وأنجز.';
  }

  // أمر صوتي من صاحب القناة: "قل ..." يكتب النص كما هو، وغير ذلك يُرسل للذكاء الاصطناعي
  async handleVoice(text) {
    const clean = String(text || '').trim();
    if (!clean) return { sent: false, reason: 'ما التقطت كلامًا' };
    if (!this.running || !this.client) return { sent: false, reason: 'البوت غير شغال' };
    const name = String(this.config.channelList[0]).replace(/^#+/, '');
    const channel = '#' + name;

    const say = clean.match(/^(?:بوت[\s,،]+)?(?:قل|قول|اكتب)\s+([\s\S]+)$/);
    if (say) {
      // نمنع أوامر تويتش (/ و .) من أن تُنفَّذ بحساب البوت بالخطأ
      const out = flatten(say[1]).replace(/^[\/.\\]+/, '').trim();
      if (!out) return { sent: false, reason: 'ما التقطت كلامًا' };
      await this.sayLong(channel, '', out);
      this.store.addBotMessage(channel, out);
      return { sent: true };
    }
    const modResult = await this.moderation.handleVoice(clean);
    if (modResult) return modResult;
    if (this.config.provider === 'none') return { sent: false, reason: 'الذكاء الاصطناعي متوقف، استخدم "قل ..."' };
    // سؤال صاحب القناة بالصوت ينحفظ في ذاكرته مثل رسائل الشات
    const entries = this.store.addMessage(channel, name.toLowerCase(), name, clean);
    const reply = await this.askAI(channel, name, clean, { login: name, entries });
    if (!reply) return { sent: false, reason: 'ما وصل رد من الذكاء الاصطناعي' };
    // منشن لصاحب القناة مثل بقية ردود البوت: الردود الصوتية بدون منشن لم تظهر في الشات عند أحد المستخدمين
    await this.sayLong(channel, `@${name}`, reply);
    return { sent: true };
  }

  complete(mem) {
    const p = this.config.provider;
    return p === 'claude' ? this.callClaude(mem) : p === 'deepseek' ? this.callDeepSeek(mem) : p === 'openai' ? this.callOpenAI(mem) : this.callGemini(mem);
  }

  // ---------- المشاركة التلقائية (اختيارية، مطفية افتراضيًا) ----------
  noteChat(user, text) {
    this.recentChat.push({ user, text: String(text).slice(0, 200) });
    while (this.recentChat.length > 6) this.recentChat.shift();
    this.humanSince++;
  }

  autoChatCfg() {
    const a = this.config && this.config.autoChat;
    if (!a || !a.enabled) return null;
    return { minutes: Math.min(180, Math.max(5, Number(a.minutes) || 30)) };
  }

  // وقت عشوائي حول المدة المحددة: من 70% إلى 130% منها
  autoChatDelayMs(minutes) {
    return Math.round(minutes * 60000 * (0.7 + this.rand() * 0.6));
  }

  scheduleAutoChat() {
    clearTimeout(this.autoTimer);
    this.autoTimer = null;
    const a = this.autoChatCfg();
    if (!a || !this.running) return;
    if (this.config.provider === 'none') {
      this.log('warn', 'المشاركة التلقائية تحتاج ذكاء اصطناعي مفعّل، فهي متوقفة');
      return;
    }
    const delay = this.autoChatDelayMs(a.minutes);
    this.log('info', `المشاركة التلقائية: المشاركة الجاية بعد حوالي ${Math.round(delay / 60000)} دقيقة`);
    this.autoTimer = setTimeout(() => {
      this.autoChatTick()
        .catch((err) => this.log('error', `المشاركة التلقائية: ${err.message}`))
        .finally(() => this.scheduleAutoChat());
    }, delay);
    if (this.autoTimer.unref) this.autoTimer.unref();
  }

  async autoChatTick() {
    if (!this.running || !this.client || !this.autoChatCfg()) return { sent: false, reason: 'متوقفة' };
    if (!this.humanSince || !this.recentChat.length) {
      this.log('info', 'المشاركة التلقائية: تخطيت هذه المرة لأن ما أحد كتب بالشات بعد آخر مشاركة');
      return { sent: false, reason: 'ما فيه كلام جديد' };
    }
    const channel = '#' + this.config.channelList[0];
    const lines = this.recentChat.map((c) => `- ${c.user}: ${c.text}`).join('\n');
    const prev = this.autoSent.length ? `\nمشاركاتك السابقة، لا تكررها ولا تشبهها:\n${this.autoSent.map((t) => `- ${t}`).join('\n')}` : '';
    const prompt = 'أنت في شات بث تويتش وتبي تشارك الشات من نفسك. اكتب رسالة وحدة قصيرة (جملة أو جملتين) ' +
      'بشكل عفوي وطبيعي، تعليق أو سؤال خفيف للمشاهدين مرتبط بآخر كلام في الشات. ' +
      'لا تبدأ بمنشن ولا تكتب مقدمة ولا تذكر أنك بوت، واكتب الرسالة فقط.\n' +
      `آخر كلام في الشات:\n${lines}${prev}`;
    let text;
    try {
      text = await this.complete([{ role: 'user', text: prompt }]);
    } catch (err) {
      this.log('error', `المشاركة التلقائية: ${err.message}`);
      return { sent: false, reason: err.message };
    }
    if (!this.running || !this.client) return { sent: false, reason: 'متوقفة' };
    // نمنع أوامر تويتش (/ و .) من أن تُنفَّذ بحساب البوت بالخطأ
    const out = trimForTwitch(text).replace(/^[\/.\\]+/, '').trim();
    if (!out) {
      this.log('warn', 'المشاركة التلقائية: وصل رد فارغ من الذكاء الاصطناعي');
      return { sent: false, reason: 'رد فارغ' };
    }
    this.say(channel, out);
    this.store.addBotMessage(channel, out);
    this.humanSince = 0;
    this.autoSent.push(out);
    while (this.autoSent.length > 3) this.autoSent.shift();
    return { sent: true, text: out };
  }

  async askAI(channel, username, question, { login = '', entries = null } = {}) {
    const prompt = this.buildPrompt(channel, String(login || username).toLowerCase(), username, question, entries);
    try {
      const text = await this.complete([{ role: 'user', text: prompt }]);
      if (!text) {
        this.log('warn', 'وصل رد فارغ من الذكاء الاصطناعي');
        return null;
      }
      const reply = flatten(text); // التقسيم لرسائل يصير عند الإرسال (sayLong)
      // نحفظ الرد في ذاكرة الشات، ونربطه برسالة الشخص حتى يتذكر وش قال له
      this.store.addBotMessage(channel, `@${username} ${reply}`);
      if (entries) this.store.setReply(entries.mine, reply);
      return reply;
    } catch (err) {
      this.log('error', `خطأ من الذكاء الاصطناعي: ${err.message}`);
      return null; // لا نكتب رسائل خطأ في الشات
    }
  }

  async http(url, init) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), AI_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(url, { ...init, signal: ctrl.signal });
      const body = await res.text();
      return { ok: res.ok, status: res.status, body };
    } catch (err) {
      if (err.name === 'AbortError') throw new Error('انتهت مهلة الاتصال بالذكاء الاصطناعي');
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  explain(status, body) {
    let detail = '';
    try { detail = JSON.parse(body).error.message || ''; } catch (_) { detail = body.slice(0, 200); }
    if (/credit balance/i.test(detail)) return 'رصيد حساب Anthropic غير كاف';
    if (/api key|API_KEY/i.test(detail) || status === 401 || status === 403) return `المفتاح غير صالح أو لا يملك صلاحية (${status})`;
    if (status === 402) return 'رصيد حساب DeepSeek غير كاف';
    if (/insufficient_quota|exceeded your current quota/i.test(detail)) return 'رصيد حساب OpenAI غير كاف';
    if (status === 404) return `الموديل غير موجود أو أُوقف: ${detail}`;
    if (status === 429) return 'تجاوزت حد الاستخدام المسموح، جرب بعد قليل';
    return `${status} ${detail}`;
  }

  async callGemini(mem) {
    const cfg = this.config;
    const model = cfg.model || DEFAULT_MODELS.gemini;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const build = (withThinking) => JSON.stringify({
      system_instruction: { parts: [{ text: cfg.personality }] },
      contents: mem.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.text }] })),
      generationConfig: {
        maxOutputTokens: MAX_REPLY_TOKENS,
        ...(withThinking ? { thinkingConfig: { thinkingLevel: 'minimal' } } : {})
      }
    });
    const headers = { 'Content-Type': 'application/json', 'x-goog-api-key': cfg.apiKey };

    let res = await this.http(url, { method: 'POST', headers, body: build(true) });
    if (res.status === 400) {
      // بعض الموديلات لا تقبل إعداد التفكير: نعيد المحاولة بدونه
      res = await this.http(url, { method: 'POST', headers, body: build(false) });
    }
    if (!res.ok) throw new Error(this.explain(res.status, res.body));
    const data = JSON.parse(res.body);
    const parts = data.candidates?.[0]?.content?.parts || [];
    return parts.map(p => p.text || '').join('').trim();
  }

  async callDeepSeek(mem) {
    const cfg = this.config;
    const res = await this.http('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({
        model: cfg.model || DEFAULT_MODELS.deepseek,
        max_tokens: MAX_REPLY_TOKENS,
        thinking: { type: 'disabled' }, // ردود سريعة بدون تفكير
        stream: false,
        messages: [{ role: 'system', content: cfg.personality }, ...mem.map(m => ({ role: m.role, content: m.text }))]
      })
    });
    if (!res.ok) throw new Error(this.explain(res.status, res.body));
    const data = JSON.parse(res.body);
    return (data.choices?.[0]?.message?.content || '').trim();
  }

  async callOpenAI(mem) {
    const cfg = this.config;
    const model = cfg.model || DEFAULT_MODELS.openai;
    // موديلات التفكير (gpt-5 و o) تحسب التفكير من حد الرد، لذلك نرفع الحد ونقلل التفكير
    const reasoning = /^(gpt-5|o\d)/i.test(model);
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` };
    const build = (effort) => JSON.stringify({
      model,
      max_completion_tokens: reasoning ? MAX_REPLY_TOKENS * 2 : MAX_REPLY_TOKENS,
      ...(effort ? { reasoning_effort: effort } : {}),
      messages: [{ role: 'system', content: cfg.personality }, ...mem.map(m => ({ role: m.role, content: m.text }))]
    });
    // بعض الموديلات لا تقبل قيمة التفكير: نجرب القيم الأقل ثم نرسل بدونها
    let res;
    for (const effort of reasoning ? ['minimal', 'none', null] : [null]) {
      res = await this.http('https://api.openai.com/v1/chat/completions', { method: 'POST', headers, body: build(effort) });
      if (res.status !== 400) break;
    }
    if (!res.ok) throw new Error(this.explain(res.status, res.body));
    const data = JSON.parse(res.body);
    return (data.choices?.[0]?.message?.content || '').trim();
  }

  async callClaude(mem) {
    const cfg = this.config;
    const res = await this.http('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': cfg.apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: cfg.model || DEFAULT_MODELS.claude,
        max_tokens: MAX_REPLY_TOKENS,
        system: cfg.personality,
        messages: mem.map(m => ({ role: m.role, content: m.text }))
      })
    });
    if (!res.ok) throw new Error(this.explain(res.status, res.body));
    const data = JSON.parse(res.body);
    return (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('').trim();
  }
}

module.exports = { TwitchBot, cleanToken, parseChannels, trimForTwitch, splitForTwitch,parseNames, buildNameMatcher, normalizeName, DEFAULT_MODELS };

// ذاكرة البوت: نوعان.
// 1) ذاكرة الشات: آخر 1000 رسالة لكل قناة، وهي لهذا البث فقط: تبقى في الذاكرة المؤقتة وتنمسح كلها عند إيقاف البوت.
// 2) ذاكرة الأشخاص: آخر 500 رسالة لكل شخص مع ردود البوت عليه، وتنحفظ في ملف memory.json وتبقى بين البثوث.
const fs = require('fs');
const path = require('path');

const CHAT_LIMIT = 1000;          // لكل قناة
const USER_LIMIT = 500;           // لكل شخص
const MAX_USERS = 3000;           // إذا زاد عدد الأشخاص نحذف الأقدم نشاطًا حتى لا يكبر الملف بلا حد
const MAX_USER_MESSAGES = 150000; // حد أعلى لمجموع رسائل كل الأشخاص (تقريبًا 20 ميجا)
const SAVE_DELAY_MS = 15000;      // نجمع التغييرات ونحفظها مرة كل 15 ثانية، وعند الإيقاف والإغلاق
const MAX_TEXT = 500;

const clip = (s, n = MAX_TEXT) => String(s || '').slice(0, n);
const validEntry = (e) => e && typeof e.text === 'string' && e.text.length > 0 && Number.isFinite(e.time);

class MemoryStore {
  constructor(opts = {}) {
    this.file = opts.file || '';
    this.log = opts.log || (() => {});
    this.now = opts.now || (() => Date.now());
    this.chatLimit = opts.chatLimit || CHAT_LIMIT;
    this.userLimit = opts.userLimit || USER_LIMIT;
    this.maxUsers = opts.maxUsers || MAX_USERS;
    this.maxUserMessages = opts.maxUserMessages || MAX_USER_MESSAGES;
    this.saveDelayMs = opts.saveDelayMs ?? SAVE_DELAY_MS;
    this.chats = new Map();   // '#قناة' -> [{ user, login, text, time, bot? }]
    this.users = new Map();   // login -> { name, messages: [{ channel, text, time, reply? }] } مرتبة من الأقدم نشاطًا للأحدث
    this.userMessages = 0;
    this.loaded = !this.file;
    this.dirty = false;
    this.timer = null;
  }

  setFile(file) {
    if (!file || file === this.file) return;
    this.saveNow();
    this.file = file;
    this.loaded = false;
  }

  load() {
    if (this.loaded) return;
    this.loaded = true;
    this.chats = new Map();
    this.users = new Map();
    this.userMessages = 0;
    let data;
    try {
      data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') return; // أول تشغيل: لا توجد ذاكرة بعد
      // ملف تالف: نحتفظ بنسخة منه ونبدأ ذاكرة جديدة بدل ما يتعطل البوت
      try { fs.renameSync(this.file, `${this.file}.broken-${this.now()}`); } catch (_) { /* نتجاهل */ }
      this.log('warn', 'ملف الذاكرة كان تالفًا، فبدأت ذاكرة جديدة واحتفظت بنسخة من القديم');
      return;
    }
    // ذاكرة الشات لا تُقرأ من الملف: كل تشغيل للبوت يبدأ بث جديد بذاكرة شات فارغة (وهذا يمسح قديم الملف عند أول حفظ)
    const users = Object.entries((data && data.users) || {})
      .filter(([, u]) => u && Array.isArray(u.messages))
      .map(([login, u]) => [login, {
        name: clip(u.name || login, 60),
        messages: u.messages.filter(validEntry).slice(-this.userLimit).map((m) => ({
          channel: clip(m.channel, 60), text: clip(m.text), time: m.time, ...(m.reply ? { reply: clip(m.reply) } : {})
        }))
      }])
      .filter(([, u]) => u.messages.length)
      .sort((a, b) => a[1].messages[a[1].messages.length - 1].time - b[1].messages[b[1].messages.length - 1].time);
    for (const [login, u] of users) {
      this.users.set(login, u);
      this.userMessages += u.messages.length;
    }
    this.evictUsers();
  }

  pushChat(channel, entry) {
    const list = this.chats.get(channel) || [];
    list.push(entry);
    if (list.length > this.chatLimit) list.splice(0, list.length - this.chatLimit);
    this.chats.set(channel, list);
  }

  // رسالة مشاهد: تنحفظ في ذاكرة الشات وفي ذاكرة الشخص، ونرجع المدخلين حتى نربط بهما رد البوت لاحقًا
  addMessage(channel, login, name, text) {
    this.load();
    const time = this.now();
    const chat = { user: clip(name, 60), login: clip(login, 60), text: clip(text), time };
    this.pushChat(channel, chat);

    let person = this.users.get(login);
    if (person) this.users.delete(login); // ننقله لآخر القائمة لأنه صار الأحدث نشاطًا
    else person = { name: chat.user, messages: [] };
    person.name = chat.user;
    const mine = { channel, text: chat.text, time };
    person.messages.push(mine);
    this.userMessages++;
    if (person.messages.length > this.userLimit) {
      const extra = person.messages.length - this.userLimit;
      person.messages.splice(0, extra);
      this.userMessages -= extra;
    }
    this.users.set(login, person);
    this.evictUsers();
    this.touch();
    return { chat, mine };
  }

  // رسالة كتبها البوت في الشات
  addBotMessage(channel, text) {
    this.load();
    const entry = { user: 'البوت', login: '', text: clip(text), time: this.now(), bot: true };
    this.pushChat(channel, entry);
    this.touch();
    return entry;
  }

  // نربط رد البوت برسالة الشخص حتى يتذكر وش قال له
  setReply(mine, text) {
    if (!mine) return;
    mine.reply = clip(text);
    this.touch();
  }

  chat(channel) {
    this.load();
    return this.chats.get(channel) || [];
  }

  user(login) {
    this.load();
    return this.users.get(login) || null;
  }

  stats() {
    this.load();
    let chat = 0;
    for (const list of this.chats.values()) chat += list.length;
    return { chat, users: this.users.size, userMessages: this.userMessages };
  }

  evictUsers() {
    while (this.users.size && (this.users.size > this.maxUsers || this.userMessages > this.maxUserMessages)) {
      const [oldest, person] = this.users.entries().next().value;
      this.users.delete(oldest);
      this.userMessages -= person.messages.length;
    }
  }

  // نهاية البث: نمسح ذاكرة الشات فقط، وذاكرة الأشخاص (رسائلهم وردود البوت عليهم) تبقى
  clearChats() {
    this.chats = new Map();
    this.dirty = true; // حتى يُحفظ الملف بدون شات قديم
  }

  clear() {
    clearTimeout(this.timer);
    this.timer = null;
    this.chats = new Map();
    this.users = new Map();
    this.userMessages = 0;
    this.loaded = true;
    this.dirty = true;
    this.saveNow();
  }

  touch() {
    this.dirty = true;
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; this.saveNow(); }, this.saveDelayMs);
    if (this.timer.unref) this.timer.unref();
  }

  saveNow() {
    clearTimeout(this.timer);
    this.timer = null;
    // لا نكتب فوق ملف ما قرأناه، حتى لا نمسح ذاكرة محفوظة بالغلط
    if (!this.file || !this.dirty || !this.loaded) return;
    const data = {
      version: 2, // الإصدار 2: بدون ذاكرة الشات (للبث الحالي فقط)
      savedAt: this.now(),
      users: Object.fromEntries(this.users)
    };
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
      fs.renameSync(tmp, this.file);
      this.dirty = false;
    } catch (err) {
      this.log('warn', `تعذر حفظ ذاكرة البوت: ${err.message}`);
    }
  }
}

module.exports = { MemoryStore, CHAT_LIMIT, USER_LIMIT };

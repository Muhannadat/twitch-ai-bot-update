# تحديث Twitch AI Bot | Twitch AI Bot Update

🇸🇦 [العربية](#العربية) · 🇬🇧 [English](#english)

---

## العربية

تحديث لبوت تويتش الذكي (Twitch AI Bot) على ويندوز: ردود بالعامية السعودية، وردود طويلة تُقسَّم على عدة رسائل، وذاكرة شات تخص كل بث.

### الجديد

- **لهجة عامية سعودية:** مكتبة لهجة ([`src/dialect.js`](src/dialect.js)) فيها قاموس فصحى ← عامية وقواعد أسلوب، تُضاف لتعليمات الذكاء الاصطناعي في الشات وفي الأوامر الصوتية.
- **ردود كاملة عندما يحتاجها الموضوع:** حد الرد صار 2000 توكن بدل 200–300، والرد الطويل يُقسَّم تلقائيًا على عدة رسائل (حتى 8) لأن رسالة تويتش لا تتجاوز 500 حرف. الجواب العادي يبقى جملة أو جملتين.
- **تنفيذ مباشر للطلبات:** قصيدة أو نص أو «قل كذا» ينفّذه البوت فورًا بدون أسئلة توضيحية.
- **ردود أكثر ترابطًا:** يُرسل للموديل القليل المفيد من الشات بدل عشرات الأسطر، ويعرف الرسالة التي ضغط عليها المشاهد Reply.
- **ذاكرة لكل بث:** ذاكرة الشات تبدأ فارغة مع كل تشغيل وتُمسح عند إيقاف البوت. رسائل الأشخاص وردود البوت عليهم تبقى محفوظة (حتى 500 رسالة لكل شخص)، لكن البوت لا يتكلم عن بثوث سابقة من نفسه، ولا يستعيد منها إلا ما له علاقة بسؤال الشخص.

### طريقة التحديث

1. أغلق Twitch AI Bot تمامًا.
2. حمّل `TwitchAIBot-Update.exe` من صفحة [آخر إصدار (Releases)](../../releases/latest).
3. شغّله (دبل كليك)، وستظهر رسالة بالنتيجة.
4. افتح البرنامج.

### المتطلبات

- ويندوز، والبرنامج مثبّت في المسار الافتراضي `%LOCALAPPDATA%\Programs\TwitchAIBot`.
- يعمل على الإصدار الأصلي (build 2026-12-02-a) وعلى التحديثات السابقة منه. أي إصدار آخر يُرفض دون تغيير أي شيء.

### الأمان والتحقق

- الملف **غير موقَّع رقميًا**، فقد يعرض ويندوز تحذير SmartScreen (اضغط More info ثم Run anyway) أو يحجبه مضاد الفيروسات.
- قبل أي تغيير يتحقق المحدِّث من إصدارك ببصمة الملف، ويحفظ نسخة احتياطية (`bot-core.js.bak-before-update` و`memory.js.bak-before-update`)، ويرفض العمل والبرنامج مفتوح.
- الملفات المضمَّنة في الـ exe موجودة هنا في [`src/`](src)، وكود المحدِّث في [`update/Updater.cs`](update/Updater.cs).
- SHA256 لملف `TwitchAIBot-Update.exe`:
  `cdcede04dd6f48f1d20bbfaf410bff0a7ab259a79689fd3b89985bae9c74ae68`

### التراجع

في مجلد `%LOCALAPPDATA%\Programs\TwitchAIBot\resources\app` انسخ `bot-core.js.bak-before-update` و`memory.js.bak-before-update` فوق `bot-core.js` و`memory.js` بعد حذف `.bak-before-update` من الاسم.

### بناء المحدِّث من المصدر

يلزم مترجم C# المرفق مع ويندوز (.NET Framework 4):

```bat
csc -nologo -target:winexe -codepage:65001 -optimize+ -out:TwitchAIBot-Update.exe ^
  -resource:src\bot-core.js,bot-core.js -resource:src\dialect.js,dialect.js -resource:src\memory.js,memory.js ^
  -reference:System.Windows.Forms.dll update\Updater.cs
```

### ملاحظات

- اللهجة تعليمات للموديل وليست فلترًا يستبدل الكلمات بعد الرد، فقد يخالفها أحيانًا.
- الرد الطويل يستهلك توكنات أكثر ووقتًا أطول، والرسائل المتتابعة قد تبدو كثيرة في شات صغير (يمكن تقليل `MAX_CHUNKS` في `src/bot-core.js`).
- اختُبر آليًا (ذاكرة، تقسيم الردود، المحدِّث على نسخ وهمية) ولم يُجرَّب على بث حي بعد.

---

## English

An update for the **Twitch AI Bot** (Windows): replies in Saudi Arabic dialect, long replies split across several chat messages, and chat memory scoped to each stream.

### What's new

- **Saudi dialect:** a dialect library ([`src/dialect.js`](src/dialect.js)) with a formal → colloquial word list and style rules, added to the AI instructions for both chat and voice commands.
- **Full answers when the topic needs it:** the reply limit is now 2000 tokens (was 200–300). Long replies are split automatically into several messages (up to 8), because a Twitch message is limited to 500 characters. Ordinary answers stay at one or two sentences.
- **Requests are carried out directly:** a poem, a text, or "say X" is done right away, with no clarifying questions.
- **More coherent replies:** the model gets a small, useful slice of the chat instead of dozens of lines, and it knows which message a viewer used Reply on.
- **Per-stream memory:** chat memory starts empty on every start and is wiped when the bot stops. Per-person messages and the bot's replies to them are kept (up to 500 per person), but the bot never brings up earlier streams on its own, and only recalls them when relevant to what that person asks.

### How to update

1. Close Twitch AI Bot completely.
2. Download `TwitchAIBot-Update.exe` from the [latest release](../../releases/latest).
3. Double-click it; a message shows the result.
4. Open the app.

### Requirements

- Windows, with the app installed at the default path `%LOCALAPPDATA%\Programs\TwitchAIBot`.
- Works on the original build (2026-12-02-a) and on earlier updates of it. Any other version is rejected and nothing is changed.

### Safety and verification

- The file is **not code-signed**, so Windows SmartScreen may warn (click *More info* → *Run anyway*), or antivirus may block it.
- Before changing anything the updater checks your version by file hash, keeps backups (`bot-core.js.bak-before-update`, `memory.js.bak-before-update`), and refuses to run while the app is open.
- The files embedded in the exe are in [`src/`](src), and the updater's code is in [`update/Updater.cs`](update/Updater.cs).
- SHA256 of `TwitchAIBot-Update.exe`:
  `cdcede04dd6f48f1d20bbfaf410bff0a7ab259a79689fd3b89985bae9c74ae68`

### Rollback

In `%LOCALAPPDATA%\Programs\TwitchAIBot\resources\app`, copy `bot-core.js.bak-before-update` and `memory.js.bak-before-update` over `bot-core.js` and `memory.js` (remove `.bak-before-update` from the name).

### Building the updater from source

Requires the C# compiler that ships with Windows (.NET Framework 4):

```bat
csc -nologo -target:winexe -codepage:65001 -optimize+ -out:TwitchAIBot-Update.exe ^
  -resource:src\bot-core.js,bot-core.js -resource:src\dialect.js,dialect.js -resource:src\memory.js,memory.js ^
  -reference:System.Windows.Forms.dll update\Updater.cs
```

### Notes

- The dialect is an instruction to the model, not a filter that rewrites words after the reply, so it may occasionally slip.
- Long replies use more tokens and take longer, and several consecutive messages can look like a lot in a small chat (lower `MAX_CHUNKS` in `src/bot-core.js`).
- Tested automatically (memory, reply splitting, the updater against fake installs); not yet tried on a live stream.

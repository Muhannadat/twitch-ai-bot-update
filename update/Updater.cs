using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Windows.Forms;

static class Updater
{
    // bot-core.js: الأصلي (build 2026-12-02-a) ونسخ التحديثات السابقة؛ التحديث يقبل أيًّا منها
    static readonly string[] KnownCore = {
        "E763C39096791AC1AA9D3A1CB00E15CD2347D8C73356C4F45B61585AFEBD8EE4",
        "79F271BABDCB31F1F80524DA915D4A6447ECA2310777FCA341227A64BBCE0B80",
        "DA69757B239979F2CF7AD1620A0E2A759E8DD09DCD6C15926695E1DA885ED2E4",
        "D20909D2935E8E5E1E9C4F91BBB95223A9B965A7D8F4C8DB1B693DBFB5EEA8AA",
    };
    // memory.js الأصلي
    const string OrigMemory = "D901290CB700EBD5F31AA9E7E1E7ABC4E4F57C3BE6EBAAEC6981C951FB45C754";
    const string Title = "تحديث Twitch AI Bot";
    static bool quiet;

    static int Done(int code, string msg, MessageBoxIcon icon)
    {
        if (!quiet)
            MessageBox.Show(msg, Title, MessageBoxButtons.OK, icon, MessageBoxDefaultButton.Button1,
                MessageBoxOptions.RtlReading | MessageBoxOptions.RightAlign);
        return code;
    }

    static string Sha256(byte[] data)
    {
        using (SHA256 sha = SHA256.Create())
            return BitConverter.ToString(sha.ComputeHash(data)).Replace("-", "");
    }

    static byte[] Embedded(string name)
    {
        using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
        using (MemoryStream ms = new MemoryStream())
        {
            s.CopyTo(ms);
            return ms.ToArray();
        }
    }

    // هل الملف موجود ومطابق للمضمَّن؟
    static bool Matches(string path, string freshHash)
    {
        return File.Exists(path) && Sha256(File.ReadAllBytes(path)) == freshHash;
    }

    // نحتفظ بأقدم نسخة احتياطية فقط، حتى يبقى الرجوع للأصل ممكنًا بعد عدة تحديثات
    static void Backup(string path, string freshHash)
    {
        string bak = path + ".bak-before-update";
        if (File.Exists(path) && !File.Exists(bak) && Sha256(File.ReadAllBytes(path)) != freshHash)
            File.Copy(path, bak);
    }

    [STAThread]
    static int Main(string[] args)
    {
        quiet = args.Length > 0 && args[0] == "--quiet"; // للاختبار الآلي فقط

        string root = Environment.GetEnvironmentVariable("LOCALAPPDATA") ?? "";
        string dir = Path.Combine(root, @"Programs\TwitchAIBot\resources\app");
        string core = Path.Combine(dir, "bot-core.js");
        string dialect = Path.Combine(dir, "dialect.js");
        string memory = Path.Combine(dir, "memory.js");

        byte[] freshCore = Embedded("bot-core.js");
        byte[] freshDialect = Embedded("dialect.js");
        byte[] freshMemory = Embedded("memory.js");
        string coreHash = Sha256(freshCore), dialectHash = Sha256(freshDialect), memoryHash = Sha256(freshMemory);

        if (!File.Exists(core))
            return Done(1, "ما لقيت برنامج Twitch AI Bot في المسار الافتراضي:\n" + core, MessageBoxIcon.Error);

        if (Process.GetProcessesByName("TwitchAIBot").Length > 0)
            return Done(2, "البرنامج شغال. أغلقه تمامًا ثم شغّل التحديث من جديد.", MessageBoxIcon.Warning);

        try
        {
            if (Matches(core, coreHash) && Matches(dialect, dialectHash) && Matches(memory, memoryHash))
                return Done(0, "البرنامج محدَّث من قبل، ما فيه شيء يتغير.", MessageBoxIcon.Information);

            string curCore = Sha256(File.ReadAllBytes(core));
            string curMemory = File.Exists(memory) ? Sha256(File.ReadAllBytes(memory)) : OrigMemory;
            bool coreKnown = curCore == coreHash || Array.IndexOf(KnownCore, curCore) >= 0;
            bool memoryKnown = curMemory == memoryHash || curMemory == OrigMemory;
            if (!coreKnown || !memoryKnown)
                return Done(3, "إصدارك يختلف عن الإصدار اللي صُنع له هذا التحديث. ما تغيّر أي شيء.", MessageBoxIcon.Warning);

            Backup(core, coreHash);
            Backup(memory, memoryHash);
            // المكتبات أولًا، لأن bot-core.js الجديد يحتاجها عند التشغيل
            File.WriteAllBytes(dialect, freshDialect);
            File.WriteAllBytes(memory, freshMemory);
            File.WriteAllBytes(core, freshCore);
        }
        catch (Exception ex)
        {
            return Done(4, "تعذر التحديث: " + ex.Message, MessageBoxIcon.Error);
        }
        return Done(0, "تم التحديث بنجاح. افتح Twitch AI Bot الآن.\n\nللتراجع: انسخ الملفين bot-core.js.bak-before-update و memory.js.bak-before-update فوق bot-core.js و memory.js (بعد حذف .bak-before-update من الاسم) في نفس المجلد.", MessageBoxIcon.Information);
    }
}

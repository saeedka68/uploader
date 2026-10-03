const { Telegraf } = require("telegraf");
const { google } = require("googleapis");
const fs = require("fs");
const axios = require("axios");
const path = require("path");
const http = require("http");

const bot = new Telegraf(process.env.BOT_TOKEN);
const MY_TELEGRAM_ID = parseInt(process.env.MY_TELEGRAM_ID);
const TELEGRAM_LIMIT = 20 * 1024 * 1024; // سقف دانلود ربات‌ها در تلگرام

// Google Drive setup
const credentials = JSON.parse(process.env.GOOGLE_CREDENTIALS);
const token = JSON.parse(process.env.GOOGLE_TOKEN);
const auth = new google.auth.OAuth2(
  credentials.installed.client_id,
  credentials.installed.client_secret,
  credentials.installed.redirect_uris[0],
);
auth.setCredentials(token);
const drive = google.drive({ version: "v3", auth });

// Access control middleware
bot.use((ctx, next) => {
  if (!ctx.from || ctx.from.id !== MY_TELEGRAM_ID) {
    return ctx.reply("❌ دسترسی غیرمجاز");
  }
  return next();
});

// ---------- Progress UI ----------
const STAGES = ["دریافت فایل از تلگرام", "آپلود به گوگل درایو", "ساخت لینک اشتراک"];

const bar = (p, len = 12) => {
  const filled = Math.round((p / 100) * len);
  return "▓".repeat(filled) + "░".repeat(len - filled);
};
const mb = (b) => (b / 1024 / 1024).toFixed(1);

function createTracker(ctx, msgId, fileName) {
  let lastText = "";
  let lastEdit = 0;
  let startTime = Date.now();

  return async function update(stage, percent, done, total, force = false) {
    const now = Date.now();
    if (!force && now - lastEdit < 1500) return; // جلوگیری از rate limit

    const lines = STAGES.map((s, i) => {
      if (i < stage) return `✅ ${s}`;
      if (i === stage) return `⏳ ${s}`;
      return `⬜ ${s}`;
    });

    let text = `📄 ${fileName}\n\n${lines.join("\n")}\n\n`;
    text += `مرحله ${Math.min(stage + 1, STAGES.length)} از ${STAGES.length}\n`;
    text += `${bar(percent)} ${percent}%`;
    if (total) {
      const elapsed = (now - startTime) / 1000;
      const speed = elapsed > 0 ? done / 1024 / elapsed : 0;
      text += `\n📦 ${mb(done)} / ${mb(total)} MB`;
      if (speed > 0) text += `  •  ${speed.toFixed(0)} KB/s`;
    }

    if (text === lastText) return;
    lastText = text;
    lastEdit = now;
    try {
      await ctx.telegram.editMessageText(ctx.chat.id, msgId, null, text);
    } catch (e) {
      // خطاهای message is not modified / rate limit را نادیده می‌گیریم
    }
  };
}

// ---------- Download ----------
async function downloadFile(fileUrl, destPath, knownSize, onProgress) {
  const response = await axios({ url: fileUrl, method: "GET", responseType: "stream" });
  const total = parseInt(response.headers["content-length"]) || knownSize || 0;
  let downloaded = 0;

  return new Promise((resolve, reject) => {
    const writer = fs.createWriteStream(destPath);
    response.data.on("data", (chunk) => {
      downloaded += chunk.length;
      const percent = total ? Math.min(100, Math.floor((downloaded / total) * 100)) : 0;
      onProgress(percent, downloaded, total);
    });
    response.data.pipe(writer);
    writer.on("finish", resolve);
    writer.on("error", reject);
    response.data.on("error", reject);
  });
}

// ---------- Upload ----------
async function uploadFile(filePath, fileName, onProgress) {
  const total = fs.statSync(filePath).size;

  const res = await drive.files.create(
    {
      requestBody: { name: fileName },
      media: { body: fs.createReadStream(filePath) },
      fields: "id",
    },
    {
      onUploadProgress: (evt) => {
        const sent = evt.bytesRead || 0;
        const percent = total ? Math.min(100, Math.floor((sent / total) * 100)) : 0;
        onProgress(percent, sent, total);
      },
    },
  );
  return res.data.id;
}

// ---------- Handler ----------
bot.on("message", async (ctx) => {
  let tempPath;
  try {
    let fileId, fileName, fileSize;
    const m = ctx.message;

    if (m.document) {
      fileId = m.document.file_id;
      fileName = m.document.file_name || `file_${m.document.file_unique_id}`;
      fileSize = m.document.file_size;
    } else if (m.photo) {
      const photo = m.photo.at(-1);
      fileId = photo.file_id;
      fileName = `photo_${photo.file_unique_id}.jpg`;
      fileSize = photo.file_size;
    } else if (m.video) {
      fileId = m.video.file_id;
      fileName = m.video.file_name || `video_${m.video.file_unique_id}.mp4`;
      fileSize = m.video.file_size;
    } else if (m.audio) {
      fileId = m.audio.file_id;
      fileName = m.audio.file_name || `audio_${m.audio.file_unique_id}.mp3`;
      fileSize = m.audio.file_size;
    } else if (m.voice) {
      fileId = m.voice.file_id;
      fileName = `voice_${m.voice.file_unique_id}.ogg`;
      fileSize = m.voice.file_size;
    } else if (m.video_note) {
      fileId = m.video_note.file_id;
      fileName = `video_note_${m.video_note.file_unique_id}.mp4`;
      fileSize = m.video_note.file_size;
    } else {
      return;
    }

    if (fileSize && fileSize > TELEGRAM_LIMIT) {
      return ctx.reply(
        `❌ حجم فایل (${mb(fileSize)} MB) بیشتر از سقف ۲۰ مگابایتی تلگرام برای ربات‌هاست.`,
      );
    }

    const progressMsg = await ctx.reply("⏳ در حال شروع...");
    const update = createTracker(ctx, progressMsg.message_id, fileName);

    // مرحله ۱: دانلود
    await update(0, 0, 0, fileSize, true);
    const fileLink = await ctx.telegram.getFileLink(fileId);
    tempPath = path.join(__dirname, `${Date.now()}_${fileName}`);
    await downloadFile(fileLink.href, tempPath, fileSize, (p, d, t) => update(0, p, d, t));
    await update(0, 100, fileSize || 0, fileSize, true);

    // مرحله ۲: آپلود
    await update(1, 0, 0, fileSize, true);
    const uploadedId = await uploadFile(tempPath, fileName, (p, d, t) => update(1, p, d, t));
    await update(1, 100, fileSize || 0, fileSize, true);

    // مرحله ۳: اشتراک‌گذاری
    await update(2, 50, 0, 0, true);
    await drive.permissions.create({
      fileId: uploadedId,
      requestBody: { role: "reader", type: "anyone" },
    });

    const fileUrl = `https://drive.google.com/file/d/${uploadedId}/view`;
    await ctx.telegram.editMessageText(
      ctx.chat.id,
      progressMsg.message_id,
      null,
      `📄 ${fileName}\n\n✅ ${STAGES[0]}\n✅ ${STAGES[1]}\n✅ ${STAGES[2]}\n\n${bar(100)} 100%\n\n🎉 آپلود کامل شد!\n🔗 ${fileUrl}`,
    );
  } catch (err) {
    console.error(err);
    ctx.reply("❌ خطا در پردازش فایل");
  } finally {
    if (tempPath && fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
  }
});

// Launch bot with polling
(async () => {
  try {
    await bot.telegram.deleteWebhook();
    await bot.launch();
    console.log("🤖 Bot launched with polling");
  } catch (err) {
    console.error("❌ Bot failed to launch:", err);
  }
})();

// Keep-alive server for Render
const port = process.env.PORT || 3000;
http
  .createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("Bot is running\n");
  })
  .listen(port);
console.log(`🌐 Keep-alive server is running on port ${port}`);
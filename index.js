const { Telegraf, Markup } = require("telegraf");
const { google } = require("googleapis");
const fs = require("fs");
const axios = require("axios");
const path = require("path");

const bot = new Telegraf(process.env.BOT_TOKEN);
const MY_TELEGRAM_ID = parseInt(process.env.MY_TELEGRAM_ID);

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
  if (ctx.from.id !== MY_TELEGRAM_ID) {
    return ctx.reply("❌ دسترسی غیرمجاز");
  }
  return next();
});

async function downloadFileWithProgress(ctx, fileUrl, destPath, progressMsgId) {
  return new Promise((resolve, reject) => {
    axios({
      url: fileUrl,
      method: "GET",
      responseType: "stream",
    })
      .then((response) => {
        const totalLength = response.headers["content-length"];
        let downloadedLength = 0;
        let lastPercent = 0;

        const writer = fs.createWriteStream(destPath);

        response.data.on("data", (chunk) => {
          downloadedLength += chunk.length;
          const percent = Math.floor((downloadedLength / totalLength) * 100);
          if (percent !== lastPercent && percent % 10 === 0) {
            lastPercent = percent;
            ctx.telegram.editMessageText(
              ctx.chat.id,
              progressMsgId,
              null,
              `⬇️ دانلود فایل: ${percent}%`,
            );
          }
        });

        response.data.pipe(writer);

        writer.on("finish", () => resolve());
        writer.on("error", (err) => reject(err));
      })
      .catch(reject);
  });
}

async function uploadFileWithProgress(ctx, filePath, fileName, progressMsgId) {
  return new Promise(async (resolve, reject) => {
    const fileSize = fs.statSync(filePath).size;
    let uploadedBytes = 0;
    let lastPercent = 0;

    const media = {
      body: fs.createReadStream(filePath).on("data", (chunk) => {
        uploadedBytes += chunk.length;
        const percent = Math.floor((uploadedBytes / fileSize) * 100);
        if (percent !== lastPercent && percent % 10 === 0) {
          lastPercent = percent;
          ctx.telegram.editMessageText(
            ctx.chat.id,
            progressMsgId,
            null,
            `☁️ آپلود فایل: ${percent}%`,
          );
        }
      }),
    };

    try {
      const res = await drive.files.create({
        requestBody: { name: fileName },
        media,
        fields: "id",
      });

      await drive.permissions.create({
        fileId: res.data.id,
        requestBody: {
          role: "reader",
          type: "anyone",
        },
      });

      resolve(res.data.id);
    } catch (err) {
      reject(err);
    }
  });
}

// Handle messages with file uploads
bot.on("message", async (ctx) => {
  try {
    let fileId, fileName;

    if (ctx.message.document) {
      fileId = ctx.message.document.file_id;
      fileName = ctx.message.document.file_name;
    } else if (ctx.message.photo) {
      const photo = ctx.message.photo.at(-1);
      fileId = photo.file_id;
      fileName = `photo_${photo.file_unique_id}.jpg`;
    } else if (ctx.message.video) {
      fileId = ctx.message.video.file_id;
      fileName =
        ctx.message.video.file_name ||
        `video_${ctx.message.video.file_unique_id}.mp4`;
    } else if (ctx.message.audio) {
      fileId = ctx.message.audio.file_id;
      fileName =
        ctx.message.audio.file_name ||
        `audio_${ctx.message.audio.file_unique_id}.mp3`;
    } else if (ctx.message.voice) {
      fileId = ctx.message.voice.file_id;
      fileName = `voice_${ctx.message.voice.file_unique_id}.ogg`;
    } else if (ctx.message.video_note) {
      fileId = ctx.message.video_note.file_id;
      fileName = `video_note_${ctx.message.video_note.file_unique_id}.mp4`;
    } else {
      return; // Skip if no supported file
    }

    const progressMsg = await ctx.reply("⬇️ در حال دانلود فایل...");

    const fileLink = await ctx.telegram.getFileLink(fileId);
    const tempPath = path.join(__dirname, fileName);

    await downloadFileWithProgress(
      ctx,
      fileLink.href,
      tempPath,
      progressMsg.message_id,
    );

    await ctx.telegram.editMessageText(
      ctx.chat.id,
      progressMsg.message_id,
      null,
      "☁️ در حال آپلود به گوگل درایو...",
    );

    const uploadedFileId = await uploadFileWithProgress(
      ctx,
      tempPath,
      fileName,
      progressMsg.message_id,
    );

    const fileUrl = `https://drive.google.com/file/d/${uploadedFileId}/view`;
    await ctx.telegram.editMessageText(
      ctx.chat.id,
      progressMsg.message_id,
      null,
      `✅ آپلود کامل شد!\n🔗 لینک:\n${fileUrl}`,
    );

    fs.unlinkSync(tempPath);
  } catch (err) {
    console.error(err);
    ctx.reply("❌ خطا در پردازش فایل");
  }
});

// Launch bot with polling (no Express, no Webhook)
(async () => {
  try {
    await bot.telegram.deleteWebhook(); // این خط باعث جلوگیری از ارور 409 میشه
    await bot.launch();
    console.log("🤖 Bot launched with polling");
  } catch (err) {
    console.error("❌ Bot failed to launch:", err);
  }
  const http = require("http");

const port = process.env.PORT || 3000;

http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("Bot is running\n");
}).listen(port);

console.log(`🌐 Keep-alive server is running on port ${port}`);

})();

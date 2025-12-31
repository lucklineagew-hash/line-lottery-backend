import express from "express";
import crypto from "crypto";
import fetch from "node-fetch";
import { createClient } from "@supabase/supabase-js";

const {
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY,
  LINE_CHANNEL_SECRET,
  LINE_CHANNEL_ACCESS_TOKEN,
  PORT
} = process.env;

const app = express();
const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

// LINE webhook 需要 raw body
app.use("/webhook", express.raw({ type: "*/*" }));

app.get("/", (req, res) => res.send("OK"));

function verifySignature(body, signature) {
  const hmac = crypto.createHmac("sha256", LINE_CHANNEL_SECRET);
  hmac.update(body);
  return hmac.digest("base64") === signature;
}

async function replyText(replyToken, texts) {
  await fetch("https://api.line.me/v2/bot/message/reply", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${LINE_CHANNEL_ACCESS_TOKEN}`
    },
    body: JSON.stringify({
      replyToken,
      messages: texts.map(t => ({ type: "text", text: t }))
    })
  });
}

function todayTW() {
  const d = new Date(Date.now() + 8 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

app.post("/webhook", async (req, res) => {
  const signature = req.header("x-line-signature");
  if (!verifySignature(req.body, signature)) {
    return res.status(401).send("Bad signature");
  }

  const body = JSON.parse(req.body.toString());
  for (const ev of body.events ?? []) {
    if (ev.type !== "message" || ev.message.type !== "text") continue;

    const userId = ev.source.userId;
    const text = ev.message.text.trim();

    // 兌換序號
    if (text.startsWith("序號")) {
      const code = text.replace("序號", "").trim();

      const { data } = await supabase
        .from("codes")
        .select("*")
        .eq("code", code)
        .maybeSingle();

      if (!data) {
        await replyText(ev.replyToken, ["❌ 序號錯誤"]);
        continue;
      }
      if (data.status !== "unused") {
        await replyText(ev.replyToken, ["⚠️ 此序號已使用"]);
        continue;
      }

      await supabase.from("codes").update({
        status: "used",
        bound_user_id: userId,
        used_at: new Date().toISOString()
      }).eq("code", code);

      await replyText(ev.replyToken, ["✅ 兌換成功！每天可抽 3 次"]);
      continue;
    }

    // 抽獎
    if (text === "抽獎" || text === "我要抽獎") {
      const { data: bound } = await supabase
        .from("codes")
        .select("code")
        .eq("bound_user_id", userId)
        .limit(1);

      if (!bound || bound.length === 0) {
        await replyText(ev.replyToken, ["⚠️ 尚未取得抽獎資格"]);
        continue;
      }

      const date = todayTW();
      const { data: daily } = await supabase
        .from("user_daily")
        .select("*")
        .eq("user_id", userId)
        .eq("date", date)
        .maybeSingle();

      const used = daily?.draws_used ?? 0;
      if (used >= 3) {
        await replyText(ev.replyToken, ["⛔ 今日抽獎次數已用完"]);
        continue;
      }

      const result = Math.random() < 0.3 ? "🎉 恭喜中獎" : "😢 未中獎";

      await supabase.from("draws").insert({
        user_id: userId,
        result,
        created_at: new Date().toISOString()
      });

      if (!daily) {
        await supabase.from("user_daily").insert({
          user_id: userId,
          date,
          draws_used: 1
        });
      } else {
        await supabase.from("user_daily").update({
          draws_used: used + 1
        }).eq("user_id", userId).eq("date", date);
      }

      await replyText(ev.replyToken, [
        result,
        `📌 今日剩餘次數：${2 - used}`
      ]);
    }
  }

  res.send("OK");
});

app.listen(PORT || 3000, () => {
  console.log("Server running");
});

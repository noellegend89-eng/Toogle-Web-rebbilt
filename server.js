require("dotenv").config();
const express = require("express");
const TelegramBot = require("node-telegram-bot-api");
const { Pool } = require("pg");
const crypto = require("crypto");

const app = express();
app.use(express.json({ limit: "20kb" }));
app.use(express.static("public"));

const { BOT_TOKEN, ADMIN_CHAT_ID, DATABASE_URL } = process.env;
if (!DATABASE_URL) console.warn("DATABASE_URL is missing. Add a PostgreSQL connection string in Render environment variables.");
if (!BOT_TOKEN || !ADMIN_CHAT_ID) console.warn("Telegram is not configured. Add BOT_TOKEN and ADMIN_CHAT_ID in Render environment variables.");

const pool = DATABASE_URL ? new Pool({
  connectionString: DATABASE_URL,
  ssl: /neon\.tech|render\.com/i.test(DATABASE_URL) ? { rejectUnauthorized: false } : undefined
}) : null;

let bot = null;
const adminId = ADMIN_CHAT_ID ? String(ADMIN_CHAT_ID) : "";

async function initDb() {
  if (!pool) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS messages (
      id BIGSERIAL PRIMARY KEY,
      client_id TEXT NOT NULL,
      username TEXT NOT NULL,
      sender TEXT NOT NULL CHECK (sender IN ('customer','admin')),
      body TEXT NOT NULL,
      telegram_message_id BIGINT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS messages_client_id_id_idx ON messages(client_id, id);
    CREATE TABLE IF NOT EXISTS reviews (
      id BIGSERIAL PRIMARY KEY,
      username TEXT NOT NULL,
      body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

function validClientId(v) {
  return typeof v === "string" && /^[a-zA-Z0-9_-]{12,80}$/.test(v);
}
function cleanText(v, max=1000) {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}
function requireDb(res) {
  if (!pool) {
    res.status(503).json({ error: "The database is not configured yet. Please try again later." });
    return false;
  }
  return true;
}

app.get("/api/health", (req, res) => res.json({ ok: true, databaseConfigured: !!pool, telegramConfigured: !!bot }));
app.get("/api/messages", async (req, res) => {
  if (!requireDb(res)) return;
  const clientId = cleanText(req.query.clientId, 80);
  const after = Math.max(0, Number(req.query.after) || 0);
  if (!validClientId(clientId)) return res.status(400).json({ error: "Invalid chat session." });
  try {
    const result = await pool.query(
      "SELECT id, sender, body, created_at FROM messages WHERE client_id=$1 AND id>$2 ORDER BY id ASC LIMIT 100",
      [clientId, after]
    );
    res.json({ messages: result.rows });
  } catch (e) {
    console.error("messages read failed", e);
    res.status(500).json({ error: "Could not load messages." });
  }
});
app.post("/api/messages", async (req, res) => {
  if (!requireDb(res)) return;
  const clientId = cleanText(req.body.clientId, 80);
  const username = cleanText(req.body.username, 32).replace(/[<>]/g, "");
  const body = cleanText(req.body.body, 1000);
  if (!validClientId(clientId) || !/^[a-zA-Z0-9_. -]{2,32}$/.test(username) || body.length < 1) {
    return res.status(400).json({ error: "Enter a valid username and message." });
  }
  try {
    const result = await pool.query(
      "INSERT INTO messages(client_id, username, sender, body) VALUES($1,$2,'customer',$3) RETURNING id, sender, body, created_at",
      [clientId, username, body]
    );
    const row = result.rows[0];
    if (bot && adminId) {
      try {
        const sent = await bot.sendMessage(adminId,
          `New TOLGOGE PROXIES message\nCustomer: ${username}\nChat reference: ${clientId}\n\n${body}\n\nReply directly to THIS Telegram message to answer the customer.`
        );
        await pool.query("UPDATE messages SET telegram_message_id=$1 WHERE id=$2", [sent.message_id, row.id]);
      } catch (e) { console.error("Telegram notification failed", e.message); }
    }
    res.json({ message: row });
  } catch (e) {
    console.error("message save failed", e);
    res.status(500).json({ error: "Message could not be saved." });
  }
});
app.get("/api/reviews", async (req, res) => {
  if (!requireDb(res)) return;
  try {
    const result = await pool.query(
      "SELECT username, body, created_at FROM reviews WHERE status='approved' ORDER BY id DESC LIMIT 30"
    );
    res.json({ reviews: result.rows });
  } catch (e) {
    console.error("reviews read failed", e);
    res.status(500).json({ error: "Could not load reviews." });
  }
});
app.post("/api/reviews", async (req, res) => {
  if (!requireDb(res)) return;
  const username = cleanText(req.body.username, 32).replace(/[<>]/g, "");
  const body = cleanText(req.body.body, 500);
  if (!/^[a-zA-Z0-9_. -]{2,32}$/.test(username) || body.length < 5) {
    return res.status(400).json({ error: "Enter a username and a review of at least 5 characters." });
  }
  try {
    const result = await pool.query(
      "INSERT INTO reviews(username, body) VALUES($1,$2) RETURNING id",
      [username, body]
    );
    const id = result.rows[0].id;
    if (bot && adminId) {
      try {
        await bot.sendMessage(adminId,
          `New review awaiting approval\nReview ID: ${id}\nFrom: ${username}\n\n${body}\n\nApprove: /approve ${id}\nReject: /reject ${id}`
        );
      } catch (e) { console.error("Review notification failed", e.message); }
    }
    res.json({ ok: true, message: "Thanks! Your review is awaiting approval." });
  } catch (e) {
    console.error("review save failed", e);
    res.status(500).json({ error: "Review could not be submitted." });
  }
});

async function startTelegram() {
  if (!BOT_TOKEN || !adminId || !pool) return;
  bot = new TelegramBot(BOT_TOKEN, { polling: true });
  bot.on("polling_error", e => console.error("Telegram polling error:", e.message));
  bot.on("message", async msg => {
    if (String(msg.chat.id) !== adminId || !msg.text) return;
    const approve = msg.text.trim().match(/^\/approve\s+(\d+)$/);
    const reject = msg.text.trim().match(/^\/reject\s+(\d+)$/);
    if (approve || reject) {
      const id = (approve || reject)[1];
      const status = approve ? "approved" : "rejected";
      try {
        const r = await pool.query("UPDATE reviews SET status=$1 WHERE id=$2 RETURNING id", [status, id]);
        await bot.sendMessage(adminId, r.rowCount ? `Review ${id}: ${status}.` : `Review ${id} was not found.`);
      } catch (e) { console.error("Review moderation failed", e); }
      return;
    }
    const replyId = msg.reply_to_message && msg.reply_to_message.message_id;
    if (!replyId) return;
    try {
      const found = await pool.query(
        "SELECT client_id, username FROM messages WHERE telegram_message_id=$1 LIMIT 1",
        [replyId]
      );
      if (!found.rowCount) {
        await bot.sendMessage(adminId, "I couldn't match that reply to a customer chat. Reply to the original customer notification.");
        return;
      }
      const { client_id, username } = found.rows[0];
      const answer = cleanText(msg.text, 1000);
      if (!answer) return;
      await pool.query(
        "INSERT INTO messages(client_id, username, sender, body) VALUES($1,$2,'admin',$3)",
        [client_id, username, answer]
      );
      await bot.sendMessage(adminId, `Your reply was delivered to ${username}'s website chat.`);
    } catch (e) {
      console.error("Telegram reply processing failed", e);
      try { await bot.sendMessage(adminId, "Sorry, I couldn't send that reply. Check the server logs."); } catch (_) {}
    }
  });
}

const port = process.env.PORT || 3000;
initDb().then(startTelegram).then(() => {
  app.listen(port, () => console.log(`TOLGOGE PROXIES listening on ${port}`));
}).catch(err => {
  console.error("Startup failed:", err);
  process.exit(1);
});

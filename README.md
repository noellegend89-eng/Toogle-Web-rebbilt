# TOLGOGE PROXIES — rebuilt website

This project provides:
- Public proxy price list
- Customer website chat using a chosen username
- Telegram notifications to the site owner
- Two-way replies: reply directly to the Telegram notification message to send a reply to that customer's website chat
- Customer reviews held for approval; approve/reject with Telegram commands

## Important setup

This project uses PostgreSQL so chat messages and reviews are stored in a database rather than a temporary local file.

### Required environment variables

Set these in your hosting provider's environment settings. Never put real secrets in GitHub.

- `BOT_TOKEN`: the new token from BotFather
- `ADMIN_CHAT_ID`: your own numeric Telegram chat ID (not the bot username or bot ID)
- `DATABASE_URL`: PostgreSQL connection string
- `PORT`: normally supplied automatically by the host

The owner must open the bot and send `/start` once before the bot can message them.

### Telegram usage

1. A customer sends a message on the website.
2. The bot sends you a Telegram notification.
3. In Telegram, use **Reply** on that exact notification and type your answer.
4. Your answer is saved and appears in that customer's website chat.
5. To approve a review, send `/approve REVIEW_ID` to the bot. To reject it, send `/reject REVIEW_ID`.

Do not reply as a new Telegram message; reply to the original notification so the system can identify the customer.

## Render deployment

- Runtime: Node
- Build command: `npm install`
- Start command: `npm start`
- Node version: 22.x (already specified in package.json)
- Add the three required environment variables above.
- Create a PostgreSQL database (for example, a managed PostgreSQL provider) and use its connection string as `DATABASE_URL`.

## Notes

- Keep the Telegram token private. If it was ever exposed publicly, revoke it with BotFather and use a fresh token.
- This starter does not take payments automatically. Customers request a package and receive payment instructions from the owner in chat.
- Do not collect passwords or sensitive customer information in chat.

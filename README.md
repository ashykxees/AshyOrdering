# OrderingBot

A Discord bot for managing Roblox commission orders.

## What it does

- Lets customers open **order tickets** from a panel.
- Staff can **accept** orders and pick products (UI, Build, Web, Personal Commission).
- Customers choose a **payment method** (Cashapp, PayPal, Stripe).
- Shows a **payment information** embed with totals and a **"I've Paid!"** button.
- A **"Wait for Support"** button pings the Support role for payment help.
- Support can re-show the payment embed with `/payment`.
- When paid, the Supplier role is pinged.
- Staff can `/close` an order, which generates an **HTML transcript**, DMs the opener, and posts the transcript to a log channel.

## Setup

1. Copy `.env.example` to `.env` and fill in the values.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Start the bot:
   ```bash
   npm start
   ```

## Commands

- `/orderpanel` — Posts the order creation panel (staff only).
- `/payment [method]` — Reshows the payment information for the current order (support/founder only).
- `/close` — Closes the current order ticket with a reason (supplier/support/founder only).

## Order flow

1. User clicks **Create Order** on the panel.
2. They enter their Roblox username and order details.
3. A private ticket channel is created and pings Support, Supplier, and Founder.
4. The user picks a product.
5. A staff member clicks **Accept Order**.
6. The user selects a payment method:
   - **Cashapp / PayPal** — shows the payment info embed with a link and totals.
   - **Stripe** — pings Support for assistance.
7. If needed, the user can press **Wait for Support** to ping Support.
8. A support member runs `/payment` to re-show the payment info embed.
9. The user clicks **I've Paid!** to ping the Supplier role.
10. Staff run `/close` to finish the order. The opener gets a DM with the transcript and reason, and the transcript is sent to the log channel.

## Environment variables

| Variable | Required | Description |
|----------|----------|-------------|
| `DISCORD_TOKEN` | Yes | Bot token from the Discord Developer Portal. |
| `ALLOWED_GUILD_ID` | Yes | The server ID where the bot operates. |
| `TICKET_CATEGORY_ID` | No | Category ID where order channels are created. |
| `TICKET_PANEL_CHANNEL_ID` | No | Channel ID where the order panel is auto-posted on startup. |
| `TRANSCRIPT_CHANNEL_ID` | No | Channel ID where closed order transcripts are sent. |
| `SUPPORT_ROLE_ID` | Yes | Support Team role ID. |
| `SUPPLIER_ROLE_ID` | Yes | Supplier role ID. |
| `FOUNDER_ROLE_ID` | Yes | Founder role ID. |
| `CASHAPP_URL` | No | Cashapp payment link. Default: `https://cash.app/$ashyknees317`. |
| `PAYPAL_URL` | No | PayPal payment link. Default: `https://www.paypal.com/paypalme/shopdesirous`. |
| `PAYPAL_SURCHARGE_PERCENT` | No | Surcharge added to PayPal payments. Default: `10`. |
| `DATABASE_URL` | No | PostgreSQL URL for persistent data across redeploys. Falls back to `data.json`. |

## Hosting on Railway

1. Connect the `ashykxees/AshyOrdering` GitHub repo to Railway.
2. Create a new service and set the start command to `npm start`.
3. Add the environment variables.
4. Make the service private (no public domain/port). The bot listens on `PORT` for health checks if Railway requires one.

## Hosting on Render

1. Add `render.yaml` if needed, or create a Background Worker.
2. Set the build command to `npm install` and start command to `npm start`.
3. Add the environment variables.

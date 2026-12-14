# AI-chat

Relay is a local, text-based AI chatbot that uses your own API key. Bring a key from OpenAI, Google Gemini, Anthropic, or OpenRouter. Each provider has a preset model, and you can enter a different chat model ID in API settings.

## Start chatting

1. Install Node.js 22 or newer.
2. On macOS, open **Start Relay.command**. You can also run `npm start` from this folder on macOS, Windows, or Linux, then open [Relay on localhost](http://127.0.0.1:4317/). No dependency install is needed.
3. Click **Add API key**, pick the provider that issued your key, paste it, and click **Save settings**.
4. Send a message. Your provider validates your key and model when you send the first request. You can continue with follow-up questions, stop a response, or start a separate chat.

Keep the terminal running while you use Relay. Press Ctrl+C in that terminal to stop it. If port 4317 is busy, run `PORT=4318 npm start` on macOS or Linux, or `$env:PORT=4318; npm start` in PowerShell. Open the address the server prints.

## Keys and conversations

- You can add a key for each supported provider and switch between them during the same tab session. Relay forwards only the selected provider’s key through the local server. Refreshing or closing the tab clears Relay’s copies.
- Chat history is stored in this browser. Delete a conversation from the sidebar to remove it from the local history.
- Relay sends recent messages from the conversation to your chosen provider to support follow-up questions. A provider may charge your account for API usage.
- If a provider rejects a key or model, update **API settings** and click **Retry** on the last message. Check your provider account for model access, API credits, and rate limits.

## Source

`server.mjs` serves the app and proxies requests to provider APIs. The interface lives in `public/`. The server listens on localhost for personal use.

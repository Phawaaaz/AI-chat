import { handleChat } from '../lib/chat.mjs';
import { keyPattern } from '../public/providers.js';

const providerKeys = {
  openai: 'OPENAI_API_KEY',
  gemini: 'GEMINI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
};

export default function chat(req, res) {
  const keys = new Map();
  for (const [provider, name] of Object.entries(providerKeys)) {
    const key = process.env[name]?.trim();
    if (key && keyPattern.test(key)) keys.set(provider, key);
  }

  return handleChat(req, res, {
    hosted: { accessCode: process.env.RELAY_ACCESS_CODE?.trim() || '', keys },
  });
}

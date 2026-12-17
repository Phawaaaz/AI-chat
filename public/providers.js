export const providers = {
  openai: {
    name: 'OpenAI', model: 'gpt-5.4-mini', label: 'GPT-5.4 mini',
    keys: 'https://platform.openai.com/api-keys',
  },
  gemini: {
    name: 'Google Gemini', model: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite',
    keys: 'https://aistudio.google.com/apikey',
  },
  anthropic: {
    name: 'Anthropic', model: 'claude-haiku-5-5', label: 'Claude Haiku 5.5',
    keys: 'https://platform.claude.com/settings/keys',
  },
  openrouter: {
    name: 'OpenRouter', model: 'openrouter/auto', label: 'Auto Router',
    keys: 'https://openrouter.ai/keys',
  },
};

export const modelIdPattern = /^[\w./:@-]{1,160}$/;
export const keyPattern = /^[!-~]{1,1024}$/;
export const messageLimit = 24000;
export const accessCodePattern = /^[!-~]{16,128}$/;

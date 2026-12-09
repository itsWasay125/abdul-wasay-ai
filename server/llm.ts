import { synthesizeLocalFallback } from './rag.js';
import type { ChatImage, ChatMessage, LlmProvider, PublicLlmProvider, RetrievalHit } from './types.js';

export interface GatewayResult {
  answer: string;
  providerUsed: string;
  modelUsed: string;
  latencyMs: number;
  fallbackUsed: boolean;
}

export function isKeylessEndpoint(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === 'api.llm7.io';
  } catch {
    return false;
  }
}

export function maskApiKey(key: string): string {
  if (!key) return '';
  if (key.length <= 8) return '••••••••';
  return `${key.slice(0, 4)}••••${key.slice(-4)}`;
}

export function toPublicProvider(provider: LlmProvider): PublicLlmProvider {
  const { apiKey, ...rest } = provider;
  return {
    ...rest,
    hasApiKey: apiKey.trim().length > 0,
    maskedKey: maskApiKey(apiKey.trim()),
  };
}

function buildSystemPrompt(baseSystemPrompt: string, hits: RetrievalHit[]): string {
  if (hits.length === 0) return baseSystemPrompt;

  const contextBlock = hits
    .map(
      (hit, i) =>
        `[${i + 1}] ${hit.documentTitle} (relevance ${Math.round(hit.score * 100)}%)\n${hit.content}`,
    )
    .join('\n\n---\n\n');

  return (
    `${baseSystemPrompt}\n\n` +
    `Use the following retrieved personal files/notes when relevant and cite them inline as [1], [2], etc.:\n\n` +
    contextBlock
  );
}

async function callOpenAiCompatible(
  provider: LlmProvider,
  systemPrompt: string,
  history: Array<{ role: 'user' | 'assistant'; content: string }>,
  userMessage: string,
  images: ChatImage[] = [],
): Promise<{ text: string; latencyMs: number }> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (provider.apiKey.trim()) {
      headers.Authorization = `Bearer ${provider.apiKey.trim()}`;
    }
    if (provider.baseUrl.includes('openrouter.ai')) {
      headers['HTTP-Referer'] = 'http://localhost:3000';
      headers['X-Title'] = 'Abdul Wasay AI';
    }

    const userContent =
      images.length > 0
        ? [
            { type: 'text', text: userMessage || 'Describe and analyze this image.' },
            ...images.map((img) => ({ type: 'image_url', image_url: { url: img.dataUrl } })),
          ]
        : userMessage;

    const messages = [
      { role: 'system', content: systemPrompt },
      ...history.slice(-24).map((m) => ({ role: m.role, content: m.content })),
      { role: 'user', content: userContent },
    ];

    const response = await fetch(provider.baseUrl, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model: provider.model,
        messages,
        temperature: 0.4,
        max_tokens: 1500,
      }),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`HTTP ${response.status}: ${errText.slice(0, 180) || response.statusText}`);
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = data.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error('Provider returned an empty response');

    return { text, latencyMs: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

export interface ProviderErrorEvent {
  providerId: string;
  providerName: string;
  model: string;
  error: string;
}

function isVisionCapable(p: LlmProvider): boolean {
  const s = `${p.baseUrl} ${p.model}`.toLowerCase();
  if (s.includes('generativelanguage.googleapis.com') || s.includes('gemini')) return true;
  if (s.includes('api.openai.com') || s.includes('gpt-4o') || s.includes('claude')) return true;
  if (s.includes('vision') || s.includes('llava') || s.includes('openrouter/free')) return true;
  return false;
}

export async function generateWithFailover(
  providers: LlmProvider[],
  preferredProviderId: string | null,
  baseSystemPrompt: string,
  userMessage: string,
  hits: RetrievalHit[],
  history: ChatMessage[] = [],
  images: ChatImage[] = [],
  onProviderError?: (event: ProviderErrorEvent) => void,
): Promise<GatewayResult> {
  const enabled = providers.filter((p) => p.enabled).sort((a, b) => a.priority - b.priority);
  let ordered = preferredProviderId
    ? [
        ...enabled.filter((p) => p.id === preferredProviderId),
        ...enabled.filter((p) => p.id !== preferredProviderId),
      ]
    : enabled;

  // When images are attached, route directly to vision-capable models first to avoid wasted 400 round-trips
  if (images.length > 0 && !preferredProviderId) {
    const visionFirst = ordered.filter(isVisionCapable);
    const rest = ordered.filter((p) => !isVisionCapable(p));
    ordered = [...visionFirst, ...rest];
  }

  const continuityNote =
    history.length > 0
      ? '\n\nContinue this ongoing conversation directly using the prior messages above. Never greet or reset with "How can I help?"; if the user sends a short follow-up like "?" or "explain", directly clarify or expand on the previous topic.'
      : '';
  const systemPrompt = buildSystemPrompt(baseSystemPrompt + continuityNote, hits);
  const simpleHistory = history.map((m) => ({ role: m.role, content: m.content }));
  let hadError = false;

  for (const provider of ordered) {
    const isLocal = isKeylessEndpoint(provider.baseUrl);
    if (!provider.apiKey.trim() && !isLocal) continue;

    const started = Date.now();
    try {
      const res = await callOpenAiCompatible(
        provider,
        systemPrompt,
        simpleHistory,
        userMessage,
        images,
      );
      provider.lastStatus = 'ok';
      provider.lastLatencyMs = res.latencyMs;
      provider.lastError = null;
      return {
        answer: res.text,
        providerUsed: provider.name,
        modelUsed: provider.model,
        latencyMs: res.latencyMs,
        fallbackUsed: hadError,
      };
    } catch (err) {
      hadError = true;
      provider.lastStatus = 'error';
      provider.lastLatencyMs = Date.now() - started;
      provider.lastError = err instanceof Error ? err.message : 'Request failed';
      onProviderError?.({
        providerId: provider.id,
        providerName: provider.name,
        model: provider.model,
        error: provider.lastError,
      });
    }
  }

  const started = Date.now();
  const localAnswer = synthesizeLocalFallback(userMessage, hits);
  return {
    answer: localAnswer,
    providerUsed: 'Local RAG Engine',
    modelUsed: 'bm25-local-v1',
    latencyMs: Math.max(1, Date.now() - started),
    fallbackUsed: true,
  };
}

export async function testProviderConnection(provider: LlmProvider): Promise<{
  ok: boolean;
  latencyMs: number;
  message: string;
}> {
  const isLocal = isKeylessEndpoint(provider.baseUrl);
  if (!provider.apiKey.trim() && !isLocal) {
    return { ok: false, latencyMs: 0, message: 'Paste an API key first before testing' };
  }

  const started = Date.now();
  try {
    const res = await callOpenAiCompatible(provider, 'Reply with: OK', [], 'Ping');
    provider.lastStatus = 'ok';
    provider.lastLatencyMs = res.latencyMs;
    provider.lastError = null;
    return {
      ok: true,
      latencyMs: res.latencyMs,
      message: `Connected (${res.latencyMs}ms): ${res.text.slice(0, 60)}`,
    };
  } catch (err) {
    const latencyMs = Date.now() - started;
    const message = err instanceof Error ? err.message : 'Connection failed';
    provider.lastStatus = 'error';
    provider.lastLatencyMs = latencyMs;
    provider.lastError = message;
    return { ok: false, latencyMs, message };
  }
}

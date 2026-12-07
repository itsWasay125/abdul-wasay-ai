import { useState, type FormEvent } from 'react';
import { Activity, ExternalLink, Key, Plus, Save, Trash2 } from 'lucide-react';
import { apiRequest } from '../api';
import type { PublicLlmProvider } from '../types';

interface ModelsViewProps {
  providers: PublicLlmProvider[];
  onProvidersChange: (providers: PublicLlmProvider[]) => void;
}

export function ModelsView({ providers, onProvidersChange }: ModelsViewProps) {
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [modelDrafts, setModelDrafts] = useState<Record<string, string>>({});
  const [testingId, setTestingId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [error, setError] = useState<string | null>(null);

  const [newName, setNewName] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [newModel, setNewModel] = useState('');
  const [newKey, setNewKey] = useState('');

  async function saveProvider(p: PublicLlmProvider) {
    setError(null);
    const payload: Record<string, unknown> = {
      model: modelDrafts[p.id] ?? p.model,
    };
    if (keyDrafts[p.id] !== undefined) {
      payload.apiKey = keyDrafts[p.id];
    }
    try {
      const res = await apiRequest<{ provider: PublicLlmProvider }>(`/api/providers/${p.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      onProvidersChange(providers.map((item) => (item.id === p.id ? res.provider : item)));
      setKeyDrafts((prev) => {
        const next = { ...prev };
        delete next[p.id];
        return next;
      });
      setMessages((prev) => ({ ...prev, [p.id]: { ok: true, text: 'Saved! Ready to chat.' } }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed');
    }
  }

  async function toggleEnabled(p: PublicLlmProvider) {
    try {
      const res = await apiRequest<{ provider: PublicLlmProvider }>(`/api/providers/${p.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !p.enabled }),
      });
      onProvidersChange(providers.map((item) => (item.id === p.id ? res.provider : item)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Toggle failed');
    }
  }

  async function runTest(p: PublicLlmProvider) {
    setTestingId(p.id);
    setError(null);
    try {
      const res = await apiRequest<{ ok: boolean; message: string; provider: PublicLlmProvider }>(
        `/api/providers/${p.id}/test`,
        { method: 'POST' },
      );
      onProvidersChange(providers.map((item) => (item.id === p.id ? res.provider : item)));
      setMessages((prev) => ({ ...prev, [p.id]: { ok: res.ok, text: res.message } }));
    } catch (err) {
      setMessages((prev) => ({
        ...prev,
        [p.id]: { ok: false, text: err instanceof Error ? err.message : 'Test failed' },
      }));
    } finally {
      setTestingId(null);
    }
  }

  async function deleteProvider(id: string) {
    try {
      await apiRequest(`/api/providers/${id}`, { method: 'DELETE' });
      onProvidersChange(providers.filter((item) => item.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    }
  }

  async function handleAdd(e: FormEvent) {
    e.preventDefault();
    if (!newName.trim() || !newUrl.trim() || !newModel.trim()) return;
    setError(null);
    try {
      const res = await apiRequest<{ provider: PublicLlmProvider }>('/api/providers', {
        method: 'POST',
        body: JSON.stringify({
          name: newName.trim(),
          baseUrl: newUrl.trim(),
          model: newModel.trim(),
          apiKey: newKey.trim(),
        }),
      });
      onProvidersChange([...providers, res.provider]);
      setNewName('');
      setNewUrl('');
      setNewModel('');
      setNewKey('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add provider');
    }
  }

  return (
    <div className="p-8 max-w-[1200px] mx-auto space-y-8">
      <div>
        <h1 className="text-[30px] font-semibold text-[var(--text)] tracking-[-0.025em]">
          Models & Free API Keys
        </h1>
        <p className="text-[16px] text-[var(--muted)] mt-1">
          Paste any permanent $0 free-tier API key (Groq, Google Gemini, OpenRouter) or connect ChatGPT / Ollama — automatic failover is built in
        </p>
      </div>

      {error ? (
        <div className="text-[15px] text-red-400 bg-red-500/10 border border-red-500/25 rounded-xl px-4 py-3">
          {error}
        </div>
      ) : null}

      <div className="space-y-4">
        {providers.map((p) => {
          const msg = messages[p.id];
          const isBuiltIn = ['prov-groq', 'prov-gemini', 'prov-openrouter', 'prov-ollama'].includes(p.id);
          return (
            <div key={p.id} className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="text-[13px] font-mono font-medium text-[var(--muted)] bg-[var(--surface-2)] border border-[var(--border)] px-2.5 py-0.5 rounded-md tabular-nums">
                      P{p.priority}
                    </span>
                    <span
                      className={`w-2.5 h-2.5 rounded-full ${
                        p.lastStatus === 'ok' || p.hasApiKey
                          ? 'bg-emerald-500'
                          : p.lastStatus === 'error'
                            ? 'bg-red-500'
                            : 'bg-neutral-500'
                      }`}
                    />
                    <h2 className="text-[19px] font-semibold text-[var(--text)]">{p.name}</h2>
                    {p.signupUrl ? (
                      <a
                        href={p.signupUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-[14px] font-medium text-[var(--muted)] hover:text-[var(--text)] underline underline-offset-4"
                      >
                        <span>Get free key</span>
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    ) : null}
                  </div>
                  <div className="text-[14px] font-mono text-[var(--muted)] mt-1">{p.baseUrl}</div>
                </div>

                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => void toggleEnabled(p)}
                    className="h-10 px-4 rounded-xl bg-[var(--surface-2)] hover:opacity-90 border border-[var(--border-strong)] text-[14px] font-medium text-[var(--text)] cursor-pointer"
                  >
                    {p.enabled ? 'Enabled' : 'Disabled'}
                  </button>
                  <button
                    type="button"
                    disabled={testingId === p.id}
                    onClick={() => void runTest(p)}
                    className="h-10 px-4 rounded-xl bg-[var(--accent-soft)] hover:opacity-90 border border-[var(--border-strong)] text-[14px] font-medium text-[var(--text)] flex items-center gap-2 cursor-pointer"
                  >
                    <Activity className="w-4 h-4" strokeWidth={1.75} />
                    <span>{testingId === p.id ? 'Testing...' : 'Test'}</span>
                  </button>
                  {!isBuiltIn ? (
                    <button
                      type="button"
                      onClick={() => void deleteProvider(p.id)}
                      className="h-10 w-10 rounded-xl flex items-center justify-center text-[var(--muted)] hover:text-red-400 cursor-pointer"
                      aria-label={`Delete ${p.name}`}
                    >
                      <Trash2 className="w-[18px] h-[18px]" strokeWidth={1.75} />
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
                <div className="md:col-span-5">
                  <label className="block text-[14px] font-medium text-[var(--muted)] mb-1.5">Model</label>
                  <input
                    type="text"
                    value={modelDrafts[p.id] ?? p.model}
                    onChange={(e) =>
                      setModelDrafts((prev) => ({ ...prev, [p.id]: e.target.value }))
                    }
                    className="w-full h-11 px-3.5 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[15px] font-mono text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                  />
                </div>
                <div className="md:col-span-5">
                  <label className="block text-[14px] font-medium text-[var(--muted)] mb-1.5">
                    API Key {p.hasApiKey ? `(${p.maskedKey})` : '(paste free key)'}
                  </label>
                  <div className="relative">
                    <Key className="w-4 h-4 text-[var(--muted)] absolute left-3.5 top-3.5" strokeWidth={1.75} />
                    <input
                      type="password"
                      value={keyDrafts[p.id] ?? ''}
                      onChange={(e) =>
                        setKeyDrafts((prev) => ({ ...prev, [p.id]: e.target.value }))
                      }
                      placeholder={p.hasApiKey ? 'Enter new key to replace' : 'Paste API key here'}
                      className="w-full h-11 pl-10 pr-3.5 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[15px] font-mono text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                </div>
                <div className="md:col-span-2 flex items-end">
                  <button
                    type="button"
                    onClick={() => void saveProvider(p)}
                    className="w-full h-11 px-4 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] text-[15px] font-semibold hover:opacity-90 flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <Save className="w-4 h-4" strokeWidth={1.75} />
                    <span>Save</span>
                  </button>
                </div>
              </div>

              {msg ? (
                <div className={`text-[14px] font-mono ${msg.ok ? 'text-emerald-400' : 'text-red-400'}`}>
                  {msg.text}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-6">
        <h2 className="text-[19px] font-semibold text-[var(--text)] mb-1">
          Add custom endpoint (OpenAI, freellmapi, Cerebras, DeepSeek)
        </h2>
        <p className="text-[14px] text-[var(--muted)] mb-4">
          Must be the API endpoint URL like https://api.openai.com/v1/chat/completions
        </p>
        <form onSubmit={handleAdd} className="grid grid-cols-1 md:grid-cols-12 gap-3.5">
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Name (e.g. OpenAI)"
            className="md:col-span-3 h-11 px-3.5 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[15px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
          />
          <input
            type="url"
            value={newUrl}
            onChange={(e) => setNewUrl(e.target.value)}
            placeholder="https://api.openai.com/v1/chat/completions"
            className="md:col-span-4 h-11 px-3.5 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[15px] font-mono text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
          />
          <input
            type="text"
            value={newModel}
            onChange={(e) => setNewModel(e.target.value)}
            placeholder="Model (e.g. gpt-4o-mini)"
            className="md:col-span-2 h-11 px-3.5 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[15px] font-mono text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
          />
          <input
            type="password"
            value={newKey}
            onChange={(e) => setNewKey(e.target.value)}
            placeholder="API key"
            className="md:col-span-2 h-11 px-3.5 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[15px] font-mono text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
          />
          <button
            type="submit"
            disabled={!newName.trim() || !newUrl.trim() || !newModel.trim()}
            className="md:col-span-1 h-11 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] text-[15px] font-semibold hover:opacity-90 disabled:opacity-40 flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-[18px] h-[18px]" strokeWidth={1.75} />
            <span>Add</span>
          </button>
        </form>
      </div>
    </div>
  );
}

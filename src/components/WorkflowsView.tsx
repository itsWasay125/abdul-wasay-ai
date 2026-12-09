import { useState, type FormEvent } from 'react';
import { Play, Plus, Trash2 } from 'lucide-react';
import { apiRequest } from '../api';
import { MarkdownText } from './MarkdownText';
import type { PersonalWorkflow } from '../types';

interface WorkflowsViewProps {
  workflows: PersonalWorkflow[];
  isOwner?: boolean;
  onWorkflowsChange: (wfs: PersonalWorkflow[]) => void;
}

export function WorkflowsView({ workflows, isOwner = true, onWorkflowsChange }: WorkflowsViewProps) {
  const [selectedId, setSelectedId] = useState<string>(workflows[0]?.id ?? '');
  const [runInput, setRunInput] = useState('');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{
    output: string;
    providerUsed: string;
    latencyMs: number;
    webhookStatus: string | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [promptTemplate, setPromptTemplate] = useState('');
  const [useRag, setUseRag] = useState(true);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [creating, setCreating] = useState(false);

  const activeWf = workflows.find((w) => w.id === selectedId) ?? workflows[0] ?? null;

  async function handleRun(e: FormEvent) {
    e.preventDefault();
    if (!activeWf || !runInput.trim()) return;
    setRunning(true);
    setError(null);
    setResult(null);
    try {
      const res = await apiRequest<{
        workflow: PersonalWorkflow;
        output: string;
        providerUsed: string;
        latencyMs: number;
        webhookStatus: string | null;
      }>(`/api/workflows/${activeWf.id}/run`, {
        method: 'POST',
        body: JSON.stringify({ input: runInput.trim() }),
      });
      onWorkflowsChange(workflows.map((w) => (w.id === res.workflow.id ? res.workflow : w)));
      setResult({
        output: res.output,
        providerUsed: res.providerUsed,
        latencyMs: res.latencyMs,
        webhookStatus: res.webhookStatus,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Workflow failed');
    } finally {
      setRunning(false);
    }
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || !promptTemplate.trim()) return;
    setCreating(true);
    setError(null);
    try {
      const res = await apiRequest<{ workflow: PersonalWorkflow }>('/api/workflows', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          description: description.trim(),
          promptTemplate: promptTemplate.trim(),
          useRag,
          webhookUrl: webhookUrl.trim(),
        }),
      });
      onWorkflowsChange([res.workflow, ...workflows]);
      setSelectedId(res.workflow.id);
      setName('');
      setDescription('');
      setPromptTemplate('');
      setWebhookUrl('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save workflow');
    } finally {
      setCreating(false);
    }
  }

  async function handleDelete(id: string) {
    try {
      await apiRequest(`/api/workflows/${id}`, { method: 'DELETE' });
      const next = workflows.filter((w) => w.id !== id);
      onWorkflowsChange(next);
      if (selectedId === id) setSelectedId(next[0]?.id ?? '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    }
  }

  return (
    <div className="p-8 max-w-[1280px] mx-auto space-y-8">
      <div>
        <h1 className="text-[30px] font-semibold text-[var(--text)] tracking-[-0.025em]">
          Personal Prompt Automations
        </h1>
        <p className="text-[16px] text-[var(--muted)] mt-1">
          One-click reusable AI workflows for coding, studying, writing, and optional webhook/n8n triggers
        </p>
      </div>

      {error ? (
        <div className="text-[15px] text-red-400 bg-red-500/10 border border-red-500/25 rounded-xl px-4 py-3">
          {error}
        </div>
      ) : null}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 space-y-3">
          {workflows.map((wf) => {
            const active = activeWf?.id === wf.id;
            return (
              <div
                key={wf.id}
                onClick={() => {
                  setSelectedId(wf.id);
                  setResult(null);
                  setError(null);
                }}
                className={`p-5 rounded-2xl border transition-colors cursor-pointer bg-[var(--surface)] ${
                  active ? 'border-[var(--accent)]' : 'border-[var(--border)] hover:border-[var(--border-strong)]'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="text-[17px] font-semibold text-[var(--text)]">{wf.name}</div>
                    <p className="text-[14px] text-[var(--muted)] mt-1 leading-relaxed">{wf.description}</p>
                    <div className="flex items-center gap-2 mt-3 text-[13px] font-mono text-[var(--muted)]">
                      <span className="px-2 py-0.5 rounded bg-[var(--surface-2)] border border-[var(--border)]">
                        {wf.useRag ? 'RAG: ON' : 'RAG: OFF'}
                      </span>
                      <span className="tabular-nums">{wf.runCount} runs</span>
                    </div>
                  </div>
                  {isOwner ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDelete(wf.id);
                      }}
                      className="p-1.5 text-[var(--muted)] hover:text-red-400 cursor-pointer"
                      aria-label={`Delete ${wf.name}`}
                    >
                      <Trash2 className="w-4 h-4" strokeWidth={1.75} />
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>

        <div className="lg:col-span-7 bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-6 space-y-5">
          {activeWf ? (
            <>
              <div>
                <h2 className="text-[20px] font-semibold text-[var(--text)]">Run: {activeWf.name}</h2>
                <p className="text-[14px] text-[var(--muted)] mt-1">{activeWf.description}</p>
              </div>

              <form onSubmit={handleRun} className="space-y-4">
                <textarea
                  rows={5}
                  value={runInput}
                  onChange={(e) => setRunInput(e.target.value)}
                  placeholder="Paste your code, topic, or notes here to run this automation..."
                  className="w-full p-4 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[16px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)] resize-y leading-relaxed"
                />
                <button
                  type="submit"
                  disabled={running || !runInput.trim()}
                  className="h-11 px-6 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] text-[15px] font-semibold hover:opacity-90 disabled:opacity-40 flex items-center gap-2 cursor-pointer"
                >
                  <Play className="w-4 h-4" strokeWidth={1.75} />
                  <span>{running ? 'Running workflow...' : 'Run automation'}</span>
                </button>
              </form>

              {result ? (
                <div className="pt-5 border-t border-[var(--border)] space-y-3">
                  {result.webhookStatus ? (
                    <div className="text-[13px] font-mono text-[var(--muted)]">
                      {result.webhookStatus}
                    </div>
                  ) : null}
                  <div className="p-5 rounded-xl bg-[var(--bg)] border border-[var(--border)]">
                    <MarkdownText content={result.output} />
                  </div>
                </div>
              ) : null}
            </>
          ) : (
            <p className="text-[15px] text-[var(--muted)]">Create a workflow below to get started.</p>
          )}
        </div>
      </div>

      {isOwner ? (
        <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-6">
          <h2 className="text-[19px] font-semibold text-[var(--text)] mb-4">Create custom automation</h2>
          <form onSubmit={handleCreate} className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Workflow name (e.g. Interview Prep Q&A)"
              className="h-11 px-4 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[15px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
            />
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Short description"
              className="h-11 px-4 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[15px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
            />
            <textarea
              rows={3}
              value={promptTemplate}
              onChange={(e) => setPromptTemplate(e.target.value)}
              placeholder="Prompt template (use {{input}} where your pasted text goes)"
              className="md:col-span-2 p-3.5 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[15px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
            />
            <input
              type="url"
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
              placeholder="Optional webhook URL (n8n, Make, Discord, Slack)"
              className="h-11 px-4 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[15px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
            />
            <div className="flex items-center justify-between gap-4">
              <label className="flex items-center gap-2 text-[15px] text-[var(--text)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={useRag}
                  onChange={(e) => setUseRag(e.target.checked)}
                  className="w-4 h-4 accent-[#dde2d7]"
                />
                <span>Include My Files (RAG)</span>
              </label>
              <button
                type="submit"
                disabled={creating || !name.trim() || !promptTemplate.trim()}
                className="h-11 px-5 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] text-[15px] font-semibold hover:opacity-90 disabled:opacity-40 flex items-center gap-2 cursor-pointer"
              >
                <Plus className="w-[18px] h-[18px]" strokeWidth={1.75} />
                <span>Save workflow</span>
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
}

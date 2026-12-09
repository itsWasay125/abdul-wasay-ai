import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  BookOpen,
  ChevronRight,
  Download,
  ExternalLink,
  FileCode2,
  Folder,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Unplug,
  Upload,
  Users,
} from 'lucide-react';
import { apiRequest, getOwnerToken } from '../api';
import { MarkdownText } from './MarkdownText';
import type { KnowledgeDocument, PublicGithubAccount } from '../types';

interface GithubRepo {
  id: number;
  name: string;
  fullName: string;
  owner: string;
  isPrivate: boolean;
  description: string;
  language: string;
  defaultBranch: string;
  updatedAt: string;
  pushedAt?: string;
  htmlUrl: string;
}

interface RepoEntry {
  name: string;
  path: string;
  type: 'file' | 'dir';
  size: number;
  sha: string;
}

interface RepoBranch {
  name: string;
  sha: string;
}

interface RepoCommit {
  sha: string;
  fullSha: string;
  message: string;
  author: string;
  date: string;
  htmlUrl: string;
}

interface RepoIssue {
  id: number;
  number: number;
  title: string;
  state: string;
  isPr: boolean;
  author: string;
  createdAt: string;
  htmlUrl: string;
}

interface OpenRepoFile {
  name: string;
  path: string;
  sha?: string;
  content: string;
  isNew?: boolean;
  isBinary?: boolean;
  tooLarge?: boolean;
  readOnly?: boolean;
}

interface StagedPushFile {
  path: string;
  content: string;
  encoding: 'base64';
  size: number;
}

interface GitHubViewProps {
  account: PublicGithubAccount;
  onAccountChange: (acc: PublicGithubAccount) => void;
  onDocumentAdded: (doc: KnowledgeDocument) => void;
}

type RepoTab = 'files' | 'commits' | 'branches' | 'issues';

function formatShortDateTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

export function GitHubView({ account, onAccountChange, onDocumentAdded }: GitHubViewProps) {
  const [tokenInput, setTokenInput] = useState('');
  const [showPersonalConnect, setShowPersonalConnect] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [repos, setRepos] = useState<GithubRepo[]>([]);
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [repoSearch, setRepoSearch] = useState('');
  const [selectedRepo, setSelectedRepo] = useState<GithubRepo | null>(null);
  const [branch, setBranch] = useState('main');
  const [tab, setTab] = useState<RepoTab>('files');

  const [branches, setBranches] = useState<RepoBranch[]>([]);
  const [commits, setCommits] = useState<RepoCommit[]>([]);
  const [latestPush, setLatestPush] = useState<RepoCommit | null>(null);
  const [entries, setEntries] = useState<RepoEntry[]>([]);
  const [issues, setIssues] = useState<RepoIssue[]>([]);
  const [currentPath, setCurrentPath] = useState('');
  const [loadingOverview, setLoadingOverview] = useState(false);

  // Active file editor
  const [openFile, setOpenFile] = useState<OpenRepoFile | null>(null);
  const [commitMsg, setCommitMsg] = useState('');
  const [committing, setCommitting] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiOutput, setAiOutput] = useState<string | null>(null);
  const [indexingRag, setIndexingRag] = useState(false);

  // Download & Push files
  const [downloadingRepo, setDownloadingRepo] = useState(false);
  const [showPushPanel, setShowPushPanel] = useState(false);
  const [pushFolder, setPushFolder] = useState('');
  const [pushMessage, setPushMessage] = useState('');
  const [stagedFiles, setStagedFiles] = useState<StagedPushFile[]>([]);
  const [pushingFiles, setPushingFiles] = useState(false);

  // Creation forms + loading states
  const [showNewRepo, setShowNewRepo] = useState(false);
  const [newRepoName, setNewRepoName] = useState('');
  const [newRepoDesc, setNewRepoDesc] = useState('');
  const [newRepoPrivate, setNewRepoPrivate] = useState(true);
  const [creatingRepo, setCreatingRepo] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  const [newBranchName, setNewBranchName] = useState('');
  const [creatingBranch, setCreatingBranch] = useState(false);
  const [issueTitle, setIssueTitle] = useState('');
  const [issueBody, setIssueBody] = useState('');
  const [creatingIssue, setCreatingIssue] = useState(false);
  const [prTitle, setPrTitle] = useState('');
  const [prHead, setPrHead] = useState('');
  const [prBase, setPrBase] = useState('');
  const [prBody, setPrBody] = useState('');
  const [creatingPr, setCreatingPr] = useState(false);

  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Request-ID & abort guards so rapid repo/branch switching never applies stale responses
  const overviewReqIdRef = useRef(0);
  const overviewAbortRef = useRef<AbortController | null>(null);
  const pathReqIdRef = useRef(0);
  const pathAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      overviewAbortRef.current?.abort();
      pathAbortRef.current?.abort();
    };
  }, []);

  const loadRepos = useCallback(async () => {
    setLoadingRepos(true);
    setError(null);
    try {
      const res = await apiRequest<{ repos: GithubRepo[] }>('/api/github/repos');
      setRepos(res.repos);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load repositories');
    } finally {
      setLoadingRepos(false);
    }
  }, []);

  useEffect(() => {
    if (account.connected) {
      void loadRepos();
    } else {
      setRepos([]);
      setSelectedRepo(null);
    }
  }, [account.connected, loadRepos]);

  const loadOverview = useCallback(
    async (repo: GithubRepo, targetBranch: string, opts?: { preserveEditor?: boolean }) => {
      const reqId = ++overviewReqIdRef.current;
      overviewAbortRef.current?.abort();
      const controller = new AbortController();
      overviewAbortRef.current = controller;

      if (!opts?.preserveEditor) {
        pathReqIdRef.current += 1;
        pathAbortRef.current?.abort();
        setLoadingOverview(true);
        setOpenFile(null);
        setAiOutput(null);
        setCurrentPath('');
      }
      setError(null);

      try {
        const res = await apiRequest<{
          branches: RepoBranch[];
          commits: RepoCommit[];
          latestPush?: RepoCommit | null;
          entries: RepoEntry[];
          issues: RepoIssue[];
        }>(
          `/api/github/repo/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/overview?branch=${encodeURIComponent(targetBranch)}`,
          { signal: controller.signal },
        );
        if (reqId !== overviewReqIdRef.current) return;
        setBranches(res.branches);
        setCommits(res.commits);
        setLatestPush(res.latestPush ?? res.commits[0] ?? null);
        if (!opts?.preserveEditor) {
          setEntries(res.entries);
        }
        setIssues(res.issues);
        setPrBase(targetBranch);
      } catch (err) {
        if (controller.signal.aborted || reqId !== overviewReqIdRef.current) return;
        setError(err instanceof Error ? err.message : 'Failed to load repository');
      } finally {
        if (reqId === overviewReqIdRef.current && !opts?.preserveEditor) {
          setLoadingOverview(false);
        }
      }
    },
    [],
  );

  function selectRepo(repo: GithubRepo) {
    pathReqIdRef.current += 1;
    pathAbortRef.current?.abort();
    setSelectedRepo(repo);
    setBranch(repo.defaultBranch || 'main');
    setBranches([]);
    setCommits([]);
    setLatestPush(null);
    setEntries([]);
    setIssues([]);
    setTab('files');
    setNotice(null);
    setError(null);
    setNewBranchName('');
    setIssueTitle('');
    setIssueBody('');
    setPrTitle('');
    setPrHead('');
    setPrBody('');
    setShowPushPanel(false);
    setStagedFiles([]);
    setPushMessage('');
    setPushFolder('');
    void loadOverview(repo, repo.defaultBranch || 'main');
  }

  async function openPath(targetPath: string, opts?: { keepOpenFile?: boolean }) {
    if (!selectedRepo) return;
    const reqId = ++pathReqIdRef.current;
    pathAbortRef.current?.abort();
    const controller = new AbortController();
    pathAbortRef.current = controller;

    setError(null);
    if (!opts?.keepOpenFile) {
      setAiOutput(null);
    }
    try {
      const res = await apiRequest<
        | { kind: 'dir'; entries: RepoEntry[] }
        | { kind: 'file'; file: OpenRepoFile }
      >(
        `/api/github/repo/${encodeURIComponent(selectedRepo.owner)}/${encodeURIComponent(selectedRepo.name)}/contents?path=${encodeURIComponent(targetPath)}&branch=${encodeURIComponent(branch)}`,
        { signal: controller.signal },
      );
      if (reqId !== pathReqIdRef.current) return;
      if (res.kind === 'dir') {
        setCurrentPath(targetPath);
        setEntries(res.entries);
        if (!opts?.keepOpenFile) {
          setOpenFile(null);
        }
      } else {
        setOpenFile(res.file);
        setCommitMsg(`Update ${res.file.name}`);
      }
    } catch (err) {
      if (controller.signal.aborted || reqId !== pathReqIdRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to open path');
    }
  }

  async function handleConnect(e: FormEvent) {
    e.preventDefault();
    if (!tokenInput.trim() || connecting) return;
    setConnecting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ account: PublicGithubAccount }>('/api/github/connect', {
        method: 'POST',
        body: JSON.stringify({ token: tokenInput.trim() }),
      });
      onAccountChange(res.account);
      setTokenInput('');
      setShowPersonalConnect(false);
      setNotice(`Connected GitHub as @${res.account.login}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Connection failed');
    } finally {
      setConnecting(false);
    }
  }

  async function handleDisconnect() {
    if (disconnecting) return;
    setDisconnecting(true);
    setError(null);
    try {
      const res = await apiRequest<{ account: PublicGithubAccount }>('/api/github/disconnect', {
        method: 'DELETE',
      });
      onAccountChange(res.account);
      setNotice('GitHub disconnected');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Disconnect failed');
    } finally {
      setDisconnecting(false);
    }
  }

  async function handleCreateRepo(e: FormEvent) {
    e.preventDefault();
    if (!newRepoName.trim() || creatingRepo) return;
    setCreatingRepo(true);
    setError(null);
    try {
      const res = await apiRequest<{ repo: GithubRepo }>('/api/github/repos', {
        method: 'POST',
        body: JSON.stringify({
          name: newRepoName.trim(),
          description: newRepoDesc.trim(),
          isPrivate: newRepoPrivate,
        }),
      });
      setRepos((prev) => [res.repo, ...prev]);
      setNewRepoName('');
      setNewRepoDesc('');
      setShowNewRepo(false);
      selectRepo(res.repo);
      setNotice(`Created repository ${res.repo.fullName}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create repository');
    } finally {
      setCreatingRepo(false);
    }
  }

  async function handleDownloadRepo() {
    if (!selectedRepo || downloadingRepo) return;
    setDownloadingRepo(true);
    setError(null);
    setNotice(null);
    try {
      const token = getOwnerToken();
      const safeBranch = branch.replace(/[^a-zA-Z0-9._-]/g, '_') || 'main';
      const fallbackFilename = `${selectedRepo.name}-${safeBranch}.zip`;
      const res = await fetch(
        `/api/github/repo/${encodeURIComponent(selectedRepo.owner)}/${encodeURIComponent(selectedRepo.name)}/download?branch=${encodeURIComponent(branch)}&mode=url`,
        {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        },
      );
      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || `Download failed (${res.status})`);
      }
      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        const data = (await res.json()) as { mode?: string; url?: string; filename?: string };
        if (data.mode === 'redirect' && data.url) {
          const a = document.createElement('a');
          a.href = data.url;
          a.download = data.filename || fallbackFilename;
          a.rel = 'noreferrer';
          document.body.appendChild(a);
          a.click();
          a.remove();
          setNotice(`Started direct download for ${data.filename || fallbackFilename}`);
          return;
        }
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fallbackFilename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      setNotice(`Downloaded ${fallbackFilename}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download failed');
    } finally {
      setDownloadingRepo(false);
    }
  }

  async function handleStagePushFiles(e: ChangeEvent<HTMLInputElement>) {
    const fileList = Array.from(e.target.files ?? []).slice(0, 30);
    if (fileList.length === 0) return;
    setError(null);
    try {
      const MAX_TOTAL_RAW_BYTES = 3_200_000; // Stays safely under Vercel 4.5 MB JSON body limit after base64 overhead
      const existingBytes = stagedFiles.reduce((sum, item) => sum + item.size, 0);
      const incomingBytes = fileList.reduce((sum, f) => sum + f.size, 0);
      if (existingBytes + incomingBytes > MAX_TOTAL_RAW_BYTES) {
        setError('Total staged files exceed 3.2 MB (Vercel serverless upload limit). Push in smaller batches.');
        return;
      }
      const prefix = pushFolder.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      const readList = await Promise.all(
        fileList.map(async (f) => ({
          path: prefix ? `${prefix}/${f.name}` : f.name,
          content: await readFileAsBase64(f),
          encoding: 'base64' as const,
          size: f.size,
        })),
      );
      setStagedFiles((prev) => {
        const map = new Map(prev.map((item) => [item.path, item]));
        for (const item of readList) map.set(item.path, item);
        return Array.from(map.values());
      });
      if (!pushMessage.trim()) {
        setPushMessage(
          fileList.length === 1 ? `Push ${fileList[0].name}` : `Push ${fileList.length} files`,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to read files');
    } finally {
      e.target.value = '';
    }
  }

  async function handlePushFiles(e: FormEvent) {
    e.preventDefault();
    if (!selectedRepo || stagedFiles.length === 0 || !pushMessage.trim() || pushingFiles) return;
    setPushingFiles(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        push: { commitSha: string; filesCount: number; branch: string; message: string };
      }>(
        `/api/github/repo/${encodeURIComponent(selectedRepo.owner)}/${encodeURIComponent(selectedRepo.name)}/push`,
        {
          method: 'POST',
          body: JSON.stringify({
            branch,
            message: pushMessage.trim(),
            files: stagedFiles.map((f) => ({
              path: f.path,
              content: f.content,
              encoding: f.encoding,
            })),
          }),
        },
      );
      setNotice(
        `Pushed ${res.push.filesCount} file(s) to ${res.push.branch} (${res.push.commitSha})`,
      );
      setStagedFiles([]);
      setPushMessage('');
      setShowPushPanel(false);
      void loadOverview(selectedRepo, branch, { preserveEditor: Boolean(openFile) });
      if (!openFile) {
        void openPath(currentPath, { keepOpenFile: false });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Push failed');
    } finally {
      setPushingFiles(false);
    }
  }

  async function handleCommitFile(e: FormEvent) {
    e.preventDefault();
    if (!selectedRepo || !openFile || openFile.readOnly || !openFile.path.trim() || !commitMsg.trim() || committing) {
      return;
    }
    setCommitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        commit: { path: string; sha: string; commitSha: string; commitUrl: string };
      }>(
        `/api/github/repo/${encodeURIComponent(selectedRepo.owner)}/${encodeURIComponent(selectedRepo.name)}/file`,
        {
          method: 'PUT',
          body: JSON.stringify({
            path: openFile.path.trim(),
            branch,
            message: commitMsg.trim(),
            content: openFile.content,
            sha: openFile.isNew ? undefined : openFile.sha,
          }),
        },
      );
      setOpenFile((prev) =>
        prev
          ? {
              ...prev,
              path: res.commit.path,
              name: res.commit.path.split('/').pop() || prev.name,
              sha: res.commit.sha,
              isNew: false,
            }
          : null,
      );
      setNotice(`Pushed ${res.commit.path} (${res.commit.commitSha}) to ${branch}`);
      // Refresh commits & current directory in the background without closing the editor or resetting currentPath
      void loadOverview(selectedRepo, branch, { preserveEditor: true });
      void openPath(currentPath, { keepOpenFile: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Commit failed');
    } finally {
      setCommitting(false);
    }
  }

  async function handleAiAnalyze(mode: 'review' | 'explain') {
    if (!selectedRepo || !openFile || openFile.readOnly || aiLoading) return;
    setAiLoading(true);
    setAiOutput(null);
    setError(null);
    try {
      const res = await apiRequest<{ output: string }>(
        `/api/github/repo/${encodeURIComponent(selectedRepo.owner)}/${encodeURIComponent(selectedRepo.name)}/ai-review`,
        {
          method: 'POST',
          body: JSON.stringify({
            path: openFile.path,
            content: openFile.content,
            mode,
          }),
        },
      );
      setAiOutput(res.output);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI analysis failed');
    } finally {
      setAiLoading(false);
    }
  }

  async function handleIndexRag() {
    if (!selectedRepo || !openFile || openFile.readOnly || indexingRag) return;
    setIndexingRag(true);
    setError(null);
    try {
      const res = await apiRequest<{ document: KnowledgeDocument }>(
        `/api/github/repo/${encodeURIComponent(selectedRepo.owner)}/${encodeURIComponent(selectedRepo.name)}/index-rag`,
        {
          method: 'POST',
          body: JSON.stringify({ path: openFile.path, content: openFile.content }),
        },
      );
      onDocumentAdded(res.document);
      setNotice(`Indexed ${res.document.title} into Personal RAG (${res.document.chunkCount} chunks)`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'RAG index failed');
    } finally {
      setIndexingRag(false);
    }
  }

  async function handleCreateBranch(e: FormEvent) {
    e.preventDefault();
    if (!selectedRepo || !newBranchName.trim() || creatingBranch) return;
    const baseBranchObj = branches.find((b) => b.name === branch) ?? branches[0];
    if (!baseBranchObj) return;
    setCreatingBranch(true);
    setError(null);
    try {
      const res = await apiRequest<{ branch: RepoBranch }>(
        `/api/github/repo/${encodeURIComponent(selectedRepo.owner)}/${encodeURIComponent(selectedRepo.name)}/branches`,
        {
          method: 'POST',
          body: JSON.stringify({ name: newBranchName.trim(), fromSha: baseBranchObj.sha }),
        },
      );
      setBranches((prev) => [res.branch, ...prev]);
      setBranch(res.branch.name);
      setNewBranchName('');
      setNotice(`Created branch ${res.branch.name}`);
      void loadOverview(selectedRepo, res.branch.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Branch creation failed');
    } finally {
      setCreatingBranch(false);
    }
  }

  async function handleCreateIssue(e: FormEvent) {
    e.preventDefault();
    if (!selectedRepo || !issueTitle.trim() || creatingIssue) return;
    setCreatingIssue(true);
    setError(null);
    try {
      const res = await apiRequest<{ issue: { number: number; title: string; htmlUrl: string } }>(
        `/api/github/repo/${encodeURIComponent(selectedRepo.owner)}/${encodeURIComponent(selectedRepo.name)}/issues`,
        {
          method: 'POST',
          body: JSON.stringify({ title: issueTitle.trim(), body: issueBody.trim() }),
        },
      );
      setIssueTitle('');
      setIssueBody('');
      setNotice(`Opened Issue #${res.issue.number}`);
      void loadOverview(selectedRepo, branch, { preserveEditor: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to open issue');
    } finally {
      setCreatingIssue(false);
    }
  }

  async function handleCreatePr(e: FormEvent) {
    e.preventDefault();
    if (!selectedRepo || !prTitle.trim() || !prHead.trim() || !prBase.trim() || creatingPr) return;
    setCreatingPr(true);
    setError(null);
    try {
      const res = await apiRequest<{ pr: { number: number; title: string; htmlUrl: string } }>(
        `/api/github/repo/${encodeURIComponent(selectedRepo.owner)}/${encodeURIComponent(selectedRepo.name)}/pulls`,
        {
          method: 'POST',
          body: JSON.stringify({
            title: prTitle.trim(),
            body: prBody.trim(),
            head: prHead.trim(),
            base: prBase.trim(),
          }),
        },
      );
      setPrTitle('');
      setPrBody('');
      setNotice(`Opened Pull Request #${res.pr.number}`);
      void loadOverview(selectedRepo, branch, { preserveEditor: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Pull request failed');
    } finally {
      setCreatingPr(false);
    }
  }

  const filteredRepos = useMemo(() => {
    const q = repoSearch.trim().toLowerCase();
    if (!q) return repos;
    return repos.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.description.toLowerCase().includes(q) ||
        r.language.toLowerCase().includes(q),
    );
  }, [repos, repoSearch]);

  if (!account.connected) {
    return (
      <div className="p-6 sm:p-8 max-w-[760px] mx-auto space-y-6">
        <div>
          <h1 className="text-[28px] font-semibold text-[var(--text)] tracking-[-0.02em]">
            GitHub & Git Repositories
          </h1>
          <p className="text-[15px] text-[var(--muted)] mt-1">
            Connect your own GitHub account privately to browse repos, commit code, create branches/issues/PRs, and run AI code reviews.
          </p>
        </div>

        {error ? (
          <div className="text-[14px] text-red-400 bg-red-500/10 border border-red-500/25 rounded-xl px-4 py-3">
            {error}
          </div>
        ) : null}

        <form
          onSubmit={handleConnect}
          className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-6 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[16px] font-semibold text-[var(--text)]">
              <KeyRound className="w-4 h-4 text-[var(--muted)]" />
              <span>Connect your GitHub Personal Access Token</span>
            </div>
            <a
              href="https://github.com/settings/tokens/new?scopes=repo,read:user&description=Abdul+Wasay+AI"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 text-[13.5px] font-medium text-[var(--text)] underline underline-offset-4 hover:opacity-80"
            >
              <span>Create token on GitHub</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>

          <p className="text-[14px] text-[var(--muted)] leading-relaxed">
            Tokens are encrypted at rest (AES-256-GCM) and never exposed to the browser. When the workspace owner connects GitHub, all joined members automatically get access to browse, download, and push to the shared repositories.
          </p>

          <input
            type="password"
            required
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            placeholder="ghp_... or github_pat_..."
            className="w-full h-11 px-4 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[15px] font-mono text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
          />

          <button
            type="submit"
            disabled={connecting || !tokenInput.trim()}
            className="h-11 px-5 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] text-[15px] font-semibold hover:opacity-90 disabled:opacity-40 flex items-center gap-2 cursor-pointer"
          >
            <GitBranch className="w-4 h-4" />
            <span>{connecting ? 'Connecting...' : 'Connect GitHub'}</span>
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="p-5 sm:p-7 max-w-[1360px] mx-auto space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          {account.avatarUrl ? (
            <img
              src={account.avatarUrl}
              alt={account.login}
              className="w-10 h-10 rounded-full border border-[var(--border-strong)]"
            />
          ) : null}
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[22px] font-semibold text-[var(--text)] tracking-[-0.02em]">
                GitHub · @{account.login}
              </h1>
              {account.shared ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[var(--accent-soft)] border border-[var(--border-strong)] text-[12px] font-medium text-[var(--text)]">
                  <Users className="w-3 h-3" />
                  <span>Shared workspace{account.connectedBy ? ` · ${account.connectedBy}` : ''}</span>
                </span>
              ) : null}
            </div>
            <p className="text-[13.5px] text-[var(--muted)]">
              Browse repos, download ZIP archives, push latest changes, open issues & PRs, or run AI code reviews
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowNewRepo((v) => !v)}
            className="h-9 px-3.5 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] text-[13.5px] font-medium flex items-center gap-1.5 cursor-pointer hover:opacity-90"
          >
            <Plus className="w-4 h-4" />
            <span>New repo</span>
          </button>
          <button
            type="button"
            disabled={loadingRepos}
            onClick={() => void loadRepos()}
            className="h-9 px-3 rounded-xl bg-[var(--surface)] border border-[var(--border)] text-[13.5px] text-[var(--muted)] hover:text-[var(--text)] disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingRepos ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          {!account.shared ? (
            <button
              type="button"
              disabled={disconnecting}
              onClick={() => void handleDisconnect()}
              className="h-9 px-3 rounded-xl bg-[var(--surface)] border border-[var(--border)] text-[13.5px] text-[var(--muted)] hover:text-red-400 disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
            >
              <Unplug className="w-3.5 h-3.5" />
              <span>{disconnecting ? 'Disconnecting...' : 'Disconnect'}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setShowPersonalConnect((v) => !v)}
              className="h-9 px-3 rounded-xl bg-[var(--surface)] border border-[var(--border)] text-[13.5px] text-[var(--muted)] hover:text-[var(--text)] flex items-center gap-1.5 cursor-pointer"
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>Use my GitHub</span>
            </button>
          )}
        </div>
      </div>

      {account.shared && showPersonalConnect ? (
        <form
          onSubmit={handleConnect}
          className="bg-[var(--surface)] border border-[var(--border-strong)] rounded-2xl p-4 flex flex-wrap items-center gap-2.5"
        >
          <input
            type="password"
            required
            aria-label="Personal GitHub Token"
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            placeholder="Paste your own GitHub token (ghp_... or github_pat_...)"
            className="flex-1 min-w-[240px] h-10 px-3.5 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[14px] font-mono text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
          />
          <button
            type="submit"
            disabled={connecting || !tokenInput.trim()}
            className="h-10 px-4 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] text-[14px] font-medium disabled:opacity-40 cursor-pointer"
          >
            {connecting ? 'Connecting...' : 'Connect my account'}
          </button>
        </form>
      ) : null}

      {error ? (
        <div className="text-[14px] text-red-400 bg-red-500/10 border border-red-500/25 rounded-xl px-4 py-2.5">
          {error}
        </div>
      ) : null}

      {notice ? (
        <div className="text-[14px] text-[var(--text)] bg-[var(--accent-soft)] border border-[var(--border-strong)] rounded-xl px-4 py-2.5">
          {notice}
        </div>
      ) : null}

      {/* Inline New Repo Form */}
      {showNewRepo ? (
        <form
          onSubmit={handleCreateRepo}
          className="bg-[var(--surface)] border border-[var(--border-strong)] rounded-2xl p-5 grid grid-cols-1 md:grid-cols-12 gap-3 items-center"
        >
          <input
            type="text"
            required
            value={newRepoName}
            onChange={(e) => setNewRepoName(e.target.value)}
            placeholder="Repository name (e.g. my-next-app)"
            className="md:col-span-4 h-10 px-3.5 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[14px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
          />
          <input
            type="text"
            value={newRepoDesc}
            onChange={(e) => setNewRepoDesc(e.target.value)}
            placeholder="Short description (optional)"
            className="md:col-span-4 h-10 px-3.5 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[14px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
          />
          <label className="md:col-span-2 flex items-center gap-2 text-[14px] text-[var(--text)] cursor-pointer">
            <input
              type="checkbox"
              checked={newRepoPrivate}
              onChange={(e) => setNewRepoPrivate(e.target.checked)}
            />
            <span>Private</span>
          </label>
          <button
            type="submit"
            disabled={creatingRepo || !newRepoName.trim()}
            className="md:col-span-2 h-10 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] text-[14px] font-medium disabled:opacity-40 cursor-pointer"
          >
            {creatingRepo ? 'Creating...' : 'Create'}
          </button>
        </form>
      ) : null}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: Repo List */}
        <div className="lg:col-span-4 bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 space-y-3 h-fit">
          <div className="relative">
            <Search className="w-4 h-4 text-[var(--muted)] absolute left-3 top-3" />
            <input
              type="text"
              value={repoSearch}
              onChange={(e) => setRepoSearch(e.target.value)}
              placeholder="Search repositories..."
              className="w-full h-10 pl-9 pr-3 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[14px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
            />
          </div>

          <div className="space-y-1.5 max-h-[580px] overflow-y-auto">
            {filteredRepos.length === 0 ? (
              <div className="py-8 text-center text-[14px] text-[var(--muted)]">
                {loadingRepos ? 'Loading repositories...' : 'No repositories found'}
              </div>
            ) : (
              filteredRepos.map((repo) => {
                const active = selectedRepo?.id === repo.id;
                return (
                  <button
                    key={repo.id}
                    type="button"
                    onClick={() => selectRepo(repo)}
                    className={`w-full text-left p-3 rounded-xl border transition-colors cursor-pointer ${
                      active
                        ? 'bg-[var(--surface-2)] border-[var(--accent)] text-[var(--text)]'
                        : 'bg-transparent border-transparent hover:bg-[var(--surface-2)]/60 text-[var(--text)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[14.5px] font-semibold truncate">{repo.name}</span>
                      {repo.isPrivate ? (
                        <Lock className="w-3.5 h-3.5 text-[var(--muted)] shrink-0" />
                      ) : null}
                    </div>
                    {repo.description ? (
                      <p className="text-[12.5px] text-[var(--muted)] line-clamp-1 mt-0.5">
                        {repo.description}
                      </p>
                    ) : null}
                    <div className="flex flex-wrap items-center gap-2 mt-1.5 text-[11.5px] font-mono text-[var(--muted)]">
                      {repo.language ? <span>{repo.language}</span> : null}
                      <span>· {repo.defaultBranch}</span>
                      {repo.pushedAt ? (
                        <span className="opacity-80">· pushed {formatShortDateTime(repo.pushedAt)}</span>
                      ) : null}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right: Repo Explorer */}
        <div className="lg:col-span-8 bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-5 space-y-4 min-h-[520px]">
          {!selectedRepo ? (
            <div className="h-full flex flex-col items-center justify-center py-20 text-center space-y-2">
              <GitBranch className="w-8 h-8 text-[var(--muted)]" strokeWidth={1.5} />
              <div className="text-[17px] font-semibold text-[var(--text)]">Select a repository</div>
              <p className="text-[14px] text-[var(--muted)] max-w-[380px]">
                Pick any repository on the left to browse code, edit & commit files, create branches/PRs, or run AI reviews.
              </p>
            </div>
          ) : (
            <>
              {/* Repo Top Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--border)]">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-[17px] font-semibold text-[var(--text)] truncate">
                    {selectedRepo.fullName}
                  </span>
                  <a
                    href={selectedRepo.htmlUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-[var(--muted)] hover:text-[var(--text)]"
                    title="Open on GitHub"
                  >
                    <ExternalLink className="w-4 h-4" />
                  </a>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={downloadingRepo}
                    onClick={() => void handleDownloadRepo()}
                    className="h-9 px-3 rounded-xl bg-[var(--surface-2)] border border-[var(--border-strong)] text-[13px] font-medium text-[var(--text)] hover:opacity-85 disabled:opacity-40 flex items-center gap-1.5 cursor-pointer"
                    title={`Download ${selectedRepo.name} (${branch}) as ZIP`}
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{downloadingRepo ? 'Downloading...' : 'Download ZIP'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowPushPanel((v) => !v)}
                    className="h-9 px-3 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] text-[13px] font-medium hover:opacity-90 flex items-center gap-1.5 cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>Push Files</span>
                  </button>
                  <button
                    type="button"
                    disabled={loadingOverview}
                    onClick={() => void loadOverview(selectedRepo, branch, { preserveEditor: Boolean(openFile) })}
                    className="h-9 px-2.5 rounded-xl bg-[var(--surface-2)] border border-[var(--border)] text-[13px] text-[var(--muted)] hover:text-[var(--text)] disabled:opacity-40 flex items-center gap-1.5 cursor-pointer"
                    title="Sync latest push"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingOverview ? 'animate-spin' : ''}`} />
                    <span>Sync</span>
                  </button>
                  <select
                    aria-label="Branch"
                    value={branch}
                    onChange={(e) => {
                      const next = e.target.value;
                      setBranch(next);
                      void loadOverview(selectedRepo, next);
                    }}
                    className="h-9 px-3 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[13px] font-mono text-[var(--text)] cursor-pointer"
                  >
                    {branches.length === 0 ? (
                      <option value={branch}>{branch}</option>
                    ) : (
                      branches.map((b) => (
                        <option key={b.name} value={b.name}>
                          {b.name}
                        </option>
                      ))
                    )}
                  </select>
                </div>
              </div>

              {/* Latest Push Summary Bar */}
              {latestPush ? (
                <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-[13px]">
                  <div className="flex items-center gap-2 min-w-0">
                    <GitCommitHorizontal className="w-4 h-4 text-[var(--muted)] shrink-0" />
                    <span className="font-semibold text-[var(--text)] shrink-0">Latest push:</span>
                    <span className="text-[var(--text)] truncate">{latestPush.message}</span>
                  </div>
                  <div className="flex items-center gap-2 font-mono text-[12px] text-[var(--muted)] shrink-0">
                    <span>{latestPush.author}</span>
                    {latestPush.date ? <span>· {formatShortDateTime(latestPush.date)}</span> : null}
                    <a
                      href={latestPush.htmlUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="px-2 py-0.5 rounded bg-[var(--surface-2)] border border-[var(--border)] text-[var(--text)] hover:opacity-80"
                    >
                      {latestPush.sha}
                    </a>
                  </div>
                </div>
              ) : null}

              {/* Inline Push Files Panel */}
              {showPushPanel ? (
                <form
                  onSubmit={handlePushFiles}
                  className="p-4 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-[14px] font-semibold text-[var(--text)]">
                      Push files to <span className="font-mono">{branch}</span>
                    </div>
                    <label className="h-8 px-3 rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] text-[12.5px] font-medium text-[var(--text)] flex items-center gap-1.5 cursor-pointer hover:opacity-85">
                      <Upload className="w-3.5 h-3.5" />
                      <span>Select files</span>
                      <input
                        type="file"
                        multiple
                        onChange={(e) => void handleStagePushFiles(e)}
                        className="hidden"
                      />
                    </label>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-12 gap-2">
                    <input
                      type="text"
                      value={pushFolder}
                      onChange={(e) => setPushFolder(e.target.value)}
                      placeholder="Target folder (optional, e.g. src/components)"
                      className="md:col-span-5 h-9 px-3 rounded-lg bg-[var(--surface)] border border-[var(--border-strong)] text-[13px] font-mono text-[var(--text)]"
                    />
                    <input
                      type="text"
                      required
                      value={pushMessage}
                      onChange={(e) => setPushMessage(e.target.value)}
                      placeholder="Commit / push message..."
                      className="md:col-span-5 h-9 px-3 rounded-lg bg-[var(--surface)] border border-[var(--border-strong)] text-[13px] text-[var(--text)]"
                    />
                    <button
                      type="submit"
                      disabled={pushingFiles || stagedFiles.length === 0 || !pushMessage.trim()}
                      className="md:col-span-2 h-9 rounded-lg bg-[var(--accent)] text-[var(--accent-ink)] text-[13px] font-medium disabled:opacity-40 cursor-pointer"
                    >
                      {pushingFiles ? 'Pushing...' : 'Push now'}
                    </button>
                  </div>

                  {stagedFiles.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {stagedFiles.map((f) => (
                        <span
                          key={f.path}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--surface)] border border-[var(--border)] text-[12px] font-mono text-[var(--text)]"
                        >
                          <span>{f.path}</span>
                          <span className="text-[var(--muted)]">({(f.size / 1024).toFixed(1)} KB)</span>
                          <button
                            type="button"
                            onClick={() => setStagedFiles((prev) => prev.filter((x) => x.path !== f.path))}
                            className="text-[var(--muted)] hover:text-red-400 cursor-pointer ml-0.5"
                            aria-label={`Remove ${f.path}`}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <div className="text-[12.5px] text-[var(--muted)]">
                      Choose one or more local files to push as a single commit to GitHub.
                    </div>
                  )}
                </form>
              ) : null}

              {/* Repo Sub-Tabs */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      { id: 'files', label: 'Files', icon: FileCode2 },
                      { id: 'commits', label: `Commits (${commits.length})`, icon: GitCommitHorizontal },
                      { id: 'branches', label: `Branches (${branches.length})`, icon: GitBranch },
                      { id: 'issues', label: `Issues & PRs (${issues.length})`, icon: GitPullRequest },
                    ] as const
                  ).map((t) => {
                    const Icon = t.icon;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setTab(t.id)}
                        className={`h-9 px-3 rounded-xl text-[13.5px] font-medium flex items-center gap-1.5 cursor-pointer transition-colors ${
                          tab === t.id
                            ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                            : 'bg-[var(--surface-2)] text-[var(--muted)] hover:text-[var(--text)]'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5" />
                        <span>{t.label}</span>
                      </button>
                    );
                  })}
                </div>

                {tab === 'files' ? (
                  <button
                    type="button"
                    onClick={() => {
                      setOpenFile({
                        name: 'new-file.md',
                        path: currentPath ? `${currentPath}/new-file.md` : 'new-file.md',
                        content: '',
                        isNew: true,
                      });
                      setCommitMsg('Add new file');
                      setAiOutput(null);
                    }}
                    className="h-9 px-3 rounded-xl border border-[var(--border-strong)] text-[13px] font-medium text-[var(--text)] hover:bg-[var(--surface-2)] flex items-center gap-1.5 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>New file</span>
                  </button>
                ) : null}
              </div>

              {loadingOverview ? (
                <div className="py-12 text-center text-[14px] text-[var(--muted)]">
                  Loading repository data...
                </div>
              ) : null}

              {/* FILES TAB */}
              {!loadingOverview && tab === 'files' ? (
                <div className="space-y-3">
                  {/* Breadcrumb */}
                  <div className="flex flex-wrap items-center gap-1 text-[13px] font-mono text-[var(--muted)]">
                    <button
                      type="button"
                      onClick={() => void openPath('')}
                      className="hover:text-[var(--text)] cursor-pointer"
                    >
                      {selectedRepo.name}
                    </button>
                    {currentPath
                      .split('/')
                      .filter(Boolean)
                      .map((part, idx, arr) => {
                        const sub = arr.slice(0, idx + 1).join('/');
                        return (
                          <span key={sub} className="inline-flex items-center gap-1">
                            <ChevronRight className="w-3.5 h-3.5" />
                            <button
                              type="button"
                              onClick={() => void openPath(sub)}
                              className="hover:text-[var(--text)] cursor-pointer"
                            >
                              {part}
                            </button>
                          </span>
                        );
                      })}
                  </div>

                  {openFile ? (
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        {openFile.isNew ? (
                          <input
                            type="text"
                            value={openFile.path}
                            onChange={(e) =>
                              setOpenFile((prev) =>
                                prev ? { ...prev, path: e.target.value, name: e.target.value.split('/').pop() || 'file' } : null,
                              )
                            }
                            placeholder="path/to/file.ts"
                            className="h-9 px-3 rounded-lg bg-[var(--bg)] border border-[var(--border-strong)] text-[13.5px] font-mono text-[var(--text)] flex-1 min-w-[200px]"
                          />
                        ) : (
                          <span className="text-[14px] font-mono font-medium text-[var(--text)]">
                            {openFile.path}
                          </span>
                        )}
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            disabled={aiLoading || openFile.readOnly}
                            onClick={() => void handleAiAnalyze('review')}
                            className="h-8 px-3 rounded-lg bg-[var(--surface-2)] border border-[var(--border)] text-[12.5px] font-medium text-[var(--text)] disabled:opacity-40 flex items-center gap-1.5 cursor-pointer"
                          >
                            <Sparkles className="w-3.5 h-3.5" />
                            <span>{aiLoading ? 'Analyzing...' : 'AI Review'}</span>
                          </button>
                          <button
                            type="button"
                            disabled={aiLoading || openFile.readOnly}
                            onClick={() => void handleAiAnalyze('explain')}
                            className="h-8 px-3 rounded-lg bg-[var(--surface-2)] border border-[var(--border)] text-[12.5px] font-medium text-[var(--text)] disabled:opacity-40 cursor-pointer"
                          >
                            AI Explain
                          </button>
                          <button
                            type="button"
                            disabled={indexingRag || openFile.readOnly}
                            onClick={() => void handleIndexRag()}
                            className="h-8 px-3 rounded-lg bg-[var(--surface-2)] border border-[var(--border)] text-[12.5px] font-medium text-[var(--text)] disabled:opacity-40 flex items-center gap-1.5 cursor-pointer"
                          >
                            <BookOpen className="w-3.5 h-3.5" />
                            <span>{indexingRag ? 'Indexing...' : 'Add to RAG'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setOpenFile(null);
                              setAiOutput(null);
                            }}
                            className="h-8 px-2.5 rounded-lg border border-[var(--border)] text-[12.5px] text-[var(--muted)] hover:text-[var(--text)] cursor-pointer"
                          >
                            Back
                          </button>
                        </div>
                      </div>

                      {openFile.readOnly ? (
                        <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 text-[13.5px] text-amber-300">
                          {openFile.tooLarge
                            ? 'This file is larger than 1 MB and is read-only here to prevent truncation or corruption. Use Download ZIP to inspect it locally.'
                            : 'This appears to be a binary file and is read-only here to prevent corruption. Use Download ZIP to inspect it locally.'}
                        </div>
                      ) : (
                        <>
                          <textarea
                            rows={14}
                            value={openFile.content}
                            onChange={(e) =>
                              setOpenFile((prev) => (prev ? { ...prev, content: e.target.value } : null))
                            }
                            className="w-full p-4 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] font-mono text-[13.5px] leading-relaxed text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                          />

                          <form onSubmit={handleCommitFile} className="flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              required
                              value={commitMsg}
                              onChange={(e) => setCommitMsg(e.target.value)}
                              placeholder="Commit message..."
                              className="flex-1 min-w-[220px] h-10 px-3.5 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[14px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                            />
                            <button
                              type="submit"
                              disabled={committing || !commitMsg.trim() || !openFile.path.trim()}
                              className="h-10 px-4 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] text-[14px] font-medium flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                            >
                              <Save className="w-4 h-4" />
                              <span>{committing ? 'Pushing...' : `Commit & Push to ${branch}`}</span>
                            </button>
                          </form>
                        </>
                      )}

                      {aiOutput ? (
                        <div className="p-4 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)]">
                          <MarkdownText content={aiOutput} />
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] overflow-hidden">
                      {entries.map((entry) => (
                        <button
                          key={entry.path}
                          type="button"
                          onClick={() => void openPath(entry.path)}
                          className="w-full px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-[var(--surface-2)]/60 text-left cursor-pointer"
                        >
                          <span className="flex items-center gap-2.5 text-[14px] text-[var(--text)] min-w-0">
                            {entry.type === 'dir' ? (
                              <Folder className="w-4 h-4 text-[var(--muted)] shrink-0" />
                            ) : (
                              <FileCode2 className="w-4 h-4 text-[var(--muted)] shrink-0" />
                            )}
                            <span className="truncate font-mono">{entry.name}</span>
                          </span>
                          {entry.type === 'file' ? (
                            <span className="text-[12px] font-mono text-[var(--muted)] tabular-nums shrink-0">
                              {(entry.size / 1024).toFixed(1)} KB
                            </span>
                          ) : null}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : null}

              {/* COMMITS TAB */}
              {!loadingOverview && tab === 'commits' ? (
                <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] overflow-hidden">
                  {commits.map((c) => (
                    <div key={c.fullSha} className="px-4 py-3 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-[14.5px] font-medium text-[var(--text)] truncate">
                          {c.message}
                        </div>
                        <div className="text-[12.5px] font-mono text-[var(--muted)] mt-0.5">
                          {c.author} · {c.date ? new Date(c.date).toLocaleDateString() : ''}
                        </div>
                      </div>
                      <a
                        href={c.htmlUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="px-2.5 py-1 rounded-lg bg-[var(--surface-2)] border border-[var(--border)] text-[12.5px] font-mono text-[var(--text)] shrink-0 hover:opacity-80"
                      >
                        {c.sha}
                      </a>
                    </div>
                  ))}
                </div>
              ) : null}

              {/* BRANCHES TAB */}
              {!loadingOverview && tab === 'branches' ? (
                <div className="space-y-4">
                  <form onSubmit={handleCreateBranch} className="flex flex-wrap gap-2">
                    <input
                      type="text"
                      required
                      value={newBranchName}
                      onChange={(e) => setNewBranchName(e.target.value)}
                      placeholder={`New branch name (from ${branch})`}
                      className="flex-1 min-w-[220px] h-10 px-3.5 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[14px] font-mono text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                    />
                    <button
                      type="submit"
                      disabled={creatingBranch || !newBranchName.trim()}
                      className="h-10 px-4 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] text-[14px] font-medium disabled:opacity-40 cursor-pointer"
                    >
                      {creatingBranch ? 'Creating...' : 'Create branch'}
                    </button>
                  </form>
                  <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] overflow-hidden">
                    {branches.map((b) => (
                      <div key={b.name} className="px-4 py-3 flex items-center justify-between gap-3">
                        <span className="font-mono text-[14px] text-[var(--text)]">{b.name}</span>
                        <span className="font-mono text-[12px] text-[var(--muted)]">
                          {b.sha.slice(0, 7)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              {/* ISSUES & PRS TAB */}
              {!loadingOverview && tab === 'issues' ? (
                <div className="space-y-5">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <form
                      onSubmit={handleCreateIssue}
                      className="p-4 rounded-xl bg-[var(--bg)] border border-[var(--border)] space-y-2.5"
                    >
                      <div className="text-[14px] font-semibold text-[var(--text)]">New Issue</div>
                      <input
                        type="text"
                        required
                        value={issueTitle}
                        onChange={(e) => setIssueTitle(e.target.value)}
                        placeholder="Issue title"
                        className="w-full h-9 px-3 rounded-lg bg-[var(--surface)] border border-[var(--border-strong)] text-[13.5px] text-[var(--text)]"
                      />
                      <textarea
                        rows={2}
                        value={issueBody}
                        onChange={(e) => setIssueBody(e.target.value)}
                        placeholder="Details (optional)"
                        className="w-full p-2.5 rounded-lg bg-[var(--surface)] border border-[var(--border-strong)] text-[13.5px] text-[var(--text)]"
                      />
                      <button
                        type="submit"
                        disabled={creatingIssue || !issueTitle.trim()}
                        className="h-9 px-3.5 rounded-lg bg-[var(--accent)] text-[var(--accent-ink)] text-[13px] font-medium disabled:opacity-40 cursor-pointer"
                      >
                        {creatingIssue ? 'Opening...' : 'Open issue'}
                      </button>
                    </form>

                    <form
                      onSubmit={handleCreatePr}
                      className="p-4 rounded-xl bg-[var(--bg)] border border-[var(--border)] space-y-2.5"
                    >
                      <div className="text-[14px] font-semibold text-[var(--text)]">New Pull Request</div>
                      <input
                        type="text"
                        required
                        value={prTitle}
                        onChange={(e) => setPrTitle(e.target.value)}
                        placeholder="PR title"
                        className="w-full h-9 px-3 rounded-lg bg-[var(--surface)] border border-[var(--border-strong)] text-[13.5px] text-[var(--text)]"
                      />
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          type="text"
                          required
                          value={prHead}
                          onChange={(e) => setPrHead(e.target.value)}
                          placeholder="head branch"
                          className="h-9 px-3 rounded-lg bg-[var(--surface)] border border-[var(--border-strong)] text-[13px] font-mono text-[var(--text)]"
                        />
                        <input
                          type="text"
                          required
                          value={prBase}
                          onChange={(e) => setPrBase(e.target.value)}
                          placeholder="base branch"
                          className="h-9 px-3 rounded-lg bg-[var(--surface)] border border-[var(--border-strong)] text-[13px] font-mono text-[var(--text)]"
                        />
                      </div>
                      <textarea
                        rows={2}
                        value={prBody}
                        onChange={(e) => setPrBody(e.target.value)}
                        placeholder="PR description (optional)"
                        className="w-full p-2.5 rounded-lg bg-[var(--surface)] border border-[var(--border-strong)] text-[13.5px] text-[var(--text)]"
                      />
                      <button
                        type="submit"
                        disabled={creatingPr || !prTitle.trim() || !prHead.trim() || !prBase.trim()}
                        className="h-9 px-3.5 rounded-lg bg-[var(--accent)] text-[var(--accent-ink)] text-[13px] font-medium disabled:opacity-40 cursor-pointer"
                      >
                        {creatingPr ? 'Creating...' : 'Create PR'}
                      </button>
                    </form>
                  </div>

                  <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] overflow-hidden">
                    {issues.length === 0 ? (
                      <div className="p-6 text-center text-[14px] text-[var(--muted)]">
                        No open issues or pull requests
                      </div>
                    ) : (
                      issues.map((it) => (
                        <a
                          key={it.id}
                          href={it.htmlUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-[var(--surface-2)]/50"
                        >
                          <div className="min-w-0">
                            <div className="text-[14px] font-medium text-[var(--text)] truncate">
                              #{it.number} {it.title}
                            </div>
                            <div className="text-[12px] font-mono text-[var(--muted)] mt-0.5">
                              {it.isPr ? 'Pull Request' : 'Issue'} · by {it.author}
                            </div>
                          </div>
                          <ExternalLink className="w-3.5 h-3.5 text-[var(--muted)] shrink-0" />
                        </a>
                      ))
                    )}
                  </div>
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

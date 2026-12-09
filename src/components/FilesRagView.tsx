import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { FileText, Search, Trash2, Upload } from 'lucide-react';
import { apiRequest } from '../api';
import type { KnowledgeDocument, RetrievalHit } from '../types';

interface FilesRagViewProps {
  documents: KnowledgeDocument[];
  isOwner?: boolean;
  onDocumentsChange: (docs: KnowledgeDocument[]) => void;
}

export function FilesRagView({ documents, isOwner = true, onDocumentsChange }: FilesRagViewProps) {
  const [title, setTitle] = useState('');
  const [tag, setTag] = useState('Notes');
  const [filename, setFilename] = useState('');
  const [content, setContent] = useState('');
  const [saving, setSaving] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<RetrievalHit[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [searching, setSearching] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleFilePick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setNotice(null);

    if (file.size > 3_200_000) {
      setError('File is too large (max 3.2 MB per upload on Vercel). Split or compress the file first.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    if (file.name.toLowerCase().endsWith('.pdf')) {
      setSaving(true);
      try {
        const dataBase64 = await new Promise<string>((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(String(r.result || ''));
          r.onerror = () => reject(new Error('Failed to read PDF'));
          r.readAsDataURL(file);
        });
        const res = await apiRequest<{ document: KnowledgeDocument }>('/api/documents/pdf', {
          method: 'POST',
          body: JSON.stringify({
            title: title.trim() || file.name.replace(/\.pdf$/i, '').replace(/[-_]+/g, ' '),
            filename: file.name,
            tag: tag.trim() || 'PDF',
            dataBase64,
          }),
        });
        onDocumentsChange([res.document, ...documents]);
        setTitle('');
        setNotice(`Parsed PDF "${res.document.title}" into ${res.document.chunkCount} searchable RAG chunks`);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'PDF upload failed');
      } finally {
        setSaving(false);
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
      return;
    }

    setFilename(file.name);
    if (!title) {
      setTitle(file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' '));
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') setContent(reader.result);
    };
    reader.readAsText(file);
  }

  async function handleAdd(e: FormEvent) {
    e.preventDefault();
    if (!title.trim() || !content.trim()) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ document: KnowledgeDocument }>('/api/documents', {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim(),
          tag: tag.trim() || 'Notes',
          filename: filename.trim() || `${title.trim().toLowerCase().replace(/\s+/g, '-')}.txt`,
          content: content.trim(),
        }),
      });
      onDocumentsChange([res.document, ...documents]);
      setTitle('');
      setFilename('');
      setContent('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      setNotice(`Indexed "${res.document.title}" into ${res.document.chunkCount} searchable RAG chunks`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: string) {
    try {
      await apiRequest(`/api/documents/${id}`, { method: 'DELETE' });
      onDocumentsChange(documents.filter((d) => d.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    }
  }

  async function handleSearch(e: FormEvent) {
    e.preventDefault();
    if (!query.trim()) return;
    setSearching(true);
    setError(null);
    try {
      const res = await apiRequest<{ hits: RetrievalHit[] }>('/api/documents/search', {
        method: 'POST',
        body: JSON.stringify({ query: query.trim() }),
      });
      setHits(res.hits);
      setHasSearched(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Search failed');
    } finally {
      setSearching(false);
    }
  }

  return (
    <div className="p-8 max-w-[1280px] mx-auto space-y-8">
      <div>
        <h1 className="text-[30px] font-semibold text-[var(--text)] tracking-[-0.025em]">
          My Files & Personal RAG
        </h1>
        <p className="text-[16px] text-[var(--muted)] mt-1">
          Upload PDFs, code files, study notes, or documentation — your AI reads them automatically when RAG is ON
        </p>
      </div>

      {error ? (
        <div className="text-[15px] text-red-400 bg-red-500/10 border border-red-500/25 rounded-xl px-4 py-3">
          {error}
        </div>
      ) : null}

      {notice ? (
        <div className="text-[15px] text-[var(--text)] bg-[var(--accent-soft)] border border-[var(--border-strong)] rounded-xl px-4 py-3">
          {notice}
        </div>
      ) : null}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-6 bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-6">
          <h2 className="text-[19px] font-semibold text-[var(--text)]">Add PDF, file, or note</h2>
          <p className="text-[14px] text-[var(--muted)] mt-1 mb-5">
            Supports .pdf (instant extraction), .md, .txt, .ts, .tsx, .js, .py, .json, .csv
          </p>

          <form onSubmit={handleAdd} className="space-y-4">
            <div className="grid grid-cols-2 gap-3.5">
              <div>
                <label className="block text-[14px] font-medium text-[var(--muted)] mb-1.5">Title</label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="My PDF or Notes"
                  className="w-full h-11 px-3.5 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[15px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                />
              </div>
              <div>
                <label className="block text-[14px] font-medium text-[var(--muted)] mb-1.5">Tag</label>
                <input
                  type="text"
                  value={tag}
                  onChange={(e) => setTag(e.target.value)}
                  placeholder="PDF / Code / Study"
                  className="w-full h-11 px-3.5 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[15px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                />
              </div>
            </div>

            <div>
              <label className="block text-[14px] font-medium text-[var(--muted)] mb-1.5">
                Choose PDF or text file
              </label>
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.txt,.md,.ts,.tsx,.js,.jsx,.py,.json,.csv,.html,.css"
                onChange={(e) => void handleFilePick(e)}
                className="block w-full text-[14px] text-[var(--muted)] file:mr-3 file:h-10 file:px-4 file:rounded-xl file:border file:border-[var(--border-strong)] file:bg-[var(--surface-2)] file:text-[var(--text)] file:text-[14px] file:font-medium hover:file:opacity-90"
              />
            </div>

            <div>
              <label className="block text-[14px] font-medium text-[var(--muted)] mb-1.5">
                Or paste text content
              </label>
              <textarea
                rows={5}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder="Paste your code, docs, or notes here..."
                className="w-full p-3.5 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[15px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)] resize-y leading-relaxed"
              />
            </div>

            <button
              type="submit"
              disabled={saving || !title.trim() || !content.trim()}
              className="h-11 px-5 rounded-xl bg-[var(--accent)] text-[var(--accent-ink)] text-[15px] font-semibold hover:opacity-90 disabled:opacity-40 flex items-center gap-2 transition-opacity cursor-pointer"
            >
              <Upload className="w-[18px] h-[18px]" strokeWidth={1.75} />
              <span>{saving ? 'Indexing...' : 'Index into RAG'}</span>
            </button>
          </form>
        </div>

        <div className="lg:col-span-6 bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-6 flex flex-col">
          <h2 className="text-[19px] font-semibold text-[var(--text)]">Test RAG retrieval</h2>
          <p className="text-[14px] text-[var(--muted)] mt-1 mb-5">
            Inspect which chunks your RAG engine pulls before sending them to the LLM
          </p>

          <form onSubmit={handleSearch} className="flex gap-3 mb-5">
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search your uploaded PDFs and files..."
              className="flex-1 h-11 px-4 rounded-xl bg-[var(--bg)] border border-[var(--border-strong)] text-[15px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
            />
            <button
              type="submit"
              disabled={searching || !query.trim()}
              className="h-11 px-5 rounded-xl bg-[var(--surface-2)] hover:opacity-90 border border-[var(--border-strong)] text-[15px] font-medium text-[var(--text)] flex items-center gap-2 cursor-pointer"
            >
              <Search className="w-[18px] h-[18px]" strokeWidth={1.75} />
              <span>Search</span>
            </button>
          </form>

          <div className="flex-1 space-y-3 overflow-y-auto max-h-[340px]">
            {hits.length === 0 ? (
              <div className="text-[15px] text-[var(--muted)] py-12 text-center border border-dashed border-[var(--border-strong)] rounded-xl">
                {hasSearched
                  ? 'No matching chunks found for that query — try different keywords'
                  : 'Run a search above to inspect matched chunks & scores'}
              </div>
            ) : (
              hits.map((hit) => (
                <div
                  key={hit.chunkId}
                  className="p-4 rounded-xl bg-[var(--bg)] border border-[var(--border)] border-l-[3px] border-l-[var(--accent)]"
                >
                  <div className="flex items-center justify-between gap-2 text-[14px]">
                    <span className="font-semibold text-[var(--text)]">
                      {hit.documentTitle} · chunk #{hit.chunkIndex + 1}
                    </span>
                    <span className="font-mono font-medium text-[var(--muted)] tabular-nums">
                      {Math.round(hit.score * 100)}%
                    </span>
                  </div>
                  <p className="text-[14px] text-[var(--muted)] mt-1.5 leading-relaxed">{hit.snippet}</p>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl overflow-hidden">
        <div className="px-6 py-5 border-b border-[var(--border)] flex items-center justify-between">
          <h2 className="text-[19px] font-semibold text-[var(--text)]">Indexed personal files</h2>
          <span className="text-[14px] font-mono text-[var(--muted)] tabular-nums">
            {documents.length} files
          </span>
        </div>

        <div className="divide-y divide-[var(--border)]">
          {documents.map((doc) => (
            <div
              key={doc.id}
              className="px-6 py-4 flex items-center justify-between gap-4 hover:bg-[var(--surface-2)]/50"
            >
              <div className="flex items-center gap-3.5 min-w-0">
                <FileText className="w-5 h-5 text-[var(--muted)] shrink-0" strokeWidth={1.75} />
                <div className="min-w-0">
                  <div className="text-[16px] font-medium text-[var(--text)] truncate">{doc.title}</div>
                  <div className="text-[13px] font-mono text-[var(--muted)] mt-0.5">
                    {doc.filename} · {doc.tag} · {doc.chunkCount} chunks · {(doc.sizeBytes / 1024).toFixed(1)} KB
                  </div>
                </div>
              </div>
              {isOwner ? (
                <button
                  type="button"
                  onClick={() => void handleDelete(doc.id)}
                  className="p-2 rounded-lg text-[var(--muted)] hover:text-red-400 cursor-pointer"
                  aria-label={`Delete ${doc.title}`}
                >
                  <Trash2 className="w-[18px] h-[18px]" strokeWidth={1.75} />
                </button>
              ) : null}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

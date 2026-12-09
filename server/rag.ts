import crypto from 'node:crypto';
import type { DocumentChunk, RetrievalHit } from './types.js';

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'do', 'for', 'from', 'has',
  'have', 'how', 'i', 'in', 'is', 'it', 'me', 'my', 'of', 'on', 'or', 'our',
  'that', 'the', 'their', 'this', 'to', 'us', 'was', 'we', 'what', 'when',
  'where', 'which', 'who', 'why', 'will', 'with', 'you', 'your',
]);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

function snapToWordBoundary(text: string, rawStart: number, maxEnd: number): number {
  if (rawStart <= 0 || rawStart >= maxEnd) return rawStart;
  if (/\s/.test(text[rawStart - 1])) return rawStart;
  for (let i = rawStart; i < maxEnd; i++) {
    if (/\s/.test(text[i])) {
      let next = i + 1;
      while (next < maxEnd && /\s/.test(text[next])) next++;
      if (next < maxEnd) return next;
      break;
    }
  }
  return rawStart;
}

export function chunkText(text: string, chunkSize = 600, overlap = 100): string[] {
  const cleaned = text.replace(/\r\n/g, '\n').trim();
  if (!cleaned) return [];

  const safeChunkSize = Math.max(80, chunkSize);
  const safeOverlap = Math.min(Math.max(0, overlap), Math.floor(safeChunkSize / 2));
  const minSplit = Math.max(1, Math.floor(safeChunkSize * 0.4));

  const paragraphs = cleaned.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const chunks: string[] = [];
  let buffer = '';

  const pushSlice = (slice: string) => {
    const trimmed = slice.trim();
    if (trimmed) chunks.push(trimmed);
  };

  for (const para of paragraphs) {
    if (!buffer) {
      buffer = para;
    } else if (buffer.length + para.length + 2 <= safeChunkSize) {
      buffer = `${buffer}\n\n${para}`;
    } else {
      pushSlice(buffer);
      const rawTailStart = Math.max(0, buffer.length - safeOverlap);
      const tailStart = snapToWordBoundary(buffer, rawTailStart, buffer.length);
      const tail = buffer.slice(tailStart).trim();
      buffer = tail ? `${tail} ${para}` : para;
    }

    while (buffer.length > safeChunkSize) {
      let splitAt = buffer.lastIndexOf('. ', safeChunkSize);
      if (splitAt < minSplit) splitAt = buffer.lastIndexOf(' ', safeChunkSize);
      if (splitAt < minSplit) splitAt = safeChunkSize;

      pushSlice(buffer.slice(0, splitAt + 1));
      const rawNextStart = Math.max(1, splitAt + 1 - safeOverlap);
      const nextStart = snapToWordBoundary(
        buffer,
        rawNextStart,
        Math.min(buffer.length, splitAt + 2),
      );
      const nextBuffer = buffer.slice(nextStart).trim();
      if (nextBuffer.length >= buffer.length) {
        buffer = buffer.slice(Math.max(1, splitAt + 1)).trim();
      } else {
        buffer = nextBuffer;
      }
    }
  }

  if (buffer.trim()) pushSlice(buffer);
  return chunks;
}

export function buildDocumentChunks(
  documentId: string,
  documentTitle: string,
  content: string,
): DocumentChunk[] {
  return chunkText(content).map((part, index) => ({
    id: `chk_${crypto.randomBytes(6).toString('hex')}`,
    documentId,
    documentTitle,
    index,
    content: part,
  }));
}

export function retrieveChunks(
  query: string,
  chunks: DocumentChunk[],
  topK = 4,
): RetrievalHit[] {
  const queryTerms = tokenize(query);
  if (queryTerms.length === 0 || chunks.length === 0) return [];

  const docFreq = new Map<string, number>();
  const chunkTokens = chunks.map((c) => {
    const tokens = tokenize(`${c.documentTitle} ${c.content}`);
    const unique = new Set(tokens);
    for (const term of unique) {
      docFreq.set(term, (docFreq.get(term) ?? 0) + 1);
    }
    return tokens;
  });

  const avgDocLen =
    chunkTokens.reduce((sum, t) => sum + t.length, 0) / Math.max(1, chunkTokens.length);
  const k1 = 1.5;
  const b = 0.75;
  const n = chunks.length;

  const scored: Array<{ chunk: DocumentChunk; rawScore: number }> = [];

  for (let i = 0; i < chunks.length; i++) {
    const tokens = chunkTokens[i];
    if (tokens.length === 0) continue;

    const tf = new Map<string, number>();
    for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);

    let score = 0;
    const titleLower = chunks[i].documentTitle.toLowerCase();

    for (const term of queryTerms) {
      const freq = tf.get(term) ?? 0;
      if (freq > 0) {
        const df = docFreq.get(term) ?? 0;
        const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
        const denom = freq + k1 * (1 - b + b * (tokens.length / avgDocLen));
        score += idf * ((freq * (k1 + 1)) / denom);
      } else {
        for (const [docTerm, docTermFreq] of tf.entries()) {
          if (
            term.length >= 4 &&
            docTerm.length >= 4 &&
            (docTerm.startsWith(term) || term.startsWith(docTerm))
          ) {
            score += 0.35 * Math.min(2, docTermFreq);
            break;
          }
        }
      }
      if (titleLower.includes(term)) score += 0.6;
    }

    // Adaptive threshold: BM25 IDF shrinks on tiny corpora (1-5 chunks), so scale cleanly with chunk count
    const minScore = n <= 2 ? 0.45 : n <= 5 ? 0.85 : 1.4;
    if (score >= minScore) scored.push({ chunk: chunks[i], rawScore: score });
  }

  scored.sort((a, bItem) => bItem.rawScore - a.rawScore);
  const top = scored.slice(0, topK);
  const maxScore = top[0]?.rawScore ?? 1;

  return top.map(({ chunk, rawScore }) => {
    const normalized = Math.min(0.98, Math.max(0.55, (rawScore / Math.max(maxScore, 1)) * 0.94));
    const cleanText = chunk.content.replace(/^#+\s*/gm, '').replace(/\s+/g, ' ').trim();
    const snippet = cleanText.length > 180 ? `${cleanText.slice(0, 177).trim()}...` : cleanText;
    return {
      chunkId: chunk.id,
      documentId: chunk.documentId,
      documentTitle: chunk.documentTitle,
      chunkIndex: chunk.index,
      score: Number(normalized.toFixed(2)),
      snippet,
      content: chunk.content,
    };
  });
}

export function synthesizeLocalFallback(query: string, hits: RetrievalHit[]): string {
  const normalized = query.trim().toLowerCase().replace(/[!?.]+$/g, '');

  if (/^(hi|hello|hey|salam|assalam|assalam o alaikum|yo|sup|how are you|good morning|good evening)$/.test(normalized)) {
    return (
      'Salam Abdul Wasay! Your personal AI workspace is live and ready.\n\n' +
      'Right now I am running in **Local RAG mode** (no external LLM key connected yet). To unlock full ChatGPT / Claude-level coding, reasoning, and chat replies for free:\n\n' +
      '1. Open **Models & API Keys** in the left sidebar\n' +
      '2. Paste a free **Groq** (`console.groq.com/keys`) or **Google Gemini** (`aistudio.google.com/apikey`) key (takes 30 seconds, $0)\n' +
      '3. Or upload your own notes/code in **My Files (RAG)** to test grounded answers right now.'
    );
  }

  if (/^(thanks|thank you|thx|shukriya|ok|okay|nice|great)$/.test(normalized)) {
    return 'Anytime! Ask me anything from your uploaded files, or connect a free Groq/Gemini API key in Models & API Keys for full LLM answers.';
  }

  if (hits.length === 0) {
    return (
      'No external LLM API key is connected yet, and I did not find a matching note in **My Files (RAG)** for that prompt.\n\n' +
      'To get full ChatGPT / Claude-style answers to any question:\n' +
      '• Open **Models & API Keys** and paste a free Groq, Google Gemini, or OpenRouter key (all have permanent $0 free tiers)\n' +
      '• Or upload your own `.md`, `.txt`, `.js`, `.ts`, `.py`, or `.json` files in **My Files (RAG)** to query them offline.'
    );
  }

  const queryTerms = new Set(tokenize(query));
  const lines: string[] = [];

  hits.slice(0, 3).forEach((hit, idx) => {
    const sentences = hit.content
      .split(/(?<=[.!?])\s+|\n+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 10);

    const ranked = sentences
      .map((sentence) => {
        const terms = tokenize(sentence);
        let overlap = 0;
        for (const t of terms) if (queryTerms.has(t)) overlap += 1;
        return { sentence, overlap };
      })
      .sort((a, b) => b.overlap - a.overlap);

    const best = ranked.slice(0, 2).map((r) => r.sentence).join(' ');
    lines.push(`**[${idx + 1}] ${hit.documentTitle}**\n${best || hit.snippet}`);
  });

  return (
    `Found ${hits.length} relevant section${hits.length === 1 ? '' : 's'} in your personal files (Local RAG mode):\n\n` +
    lines.join('\n\n')
  );
}

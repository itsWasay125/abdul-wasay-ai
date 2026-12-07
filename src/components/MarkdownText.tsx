import { useState, type ComponentPropsWithoutRef } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Copy } from 'lucide-react';

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);

  function handleCopy() {
    navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  }

  return (
    <div className="my-5 rounded-xl overflow-hidden border border-[var(--border-strong)] bg-[#111312] text-[#f6f5f1]">
      <div className="flex items-center justify-between px-4 py-2.5 bg-[#1b1e1c] border-b border-white/10 text-[13px] font-mono text-[#a6aba3]">
        <span>{lang || 'code'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="flex items-center gap-1.5 text-[#dde2d7] hover:text-white cursor-pointer"
        >
          {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
          <span>{copied ? 'Copied' : 'Copy code'}</span>
        </button>
      </div>
      <pre className="p-4 overflow-x-auto text-[14px] leading-relaxed font-mono m-0">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function renderCellContent(children: React.ReactNode) {
  if (typeof children === 'string') {
    const trimmed = children.trim();
    if (HEX_COLOR_RE.test(trimmed)) {
      return (
        <span className="inline-flex items-center gap-2 font-mono text-[14px]">
          <span
            className="w-3.5 h-3.5 rounded border border-black/20 shrink-0"
            style={{ backgroundColor: trimmed }}
          />
          <span>{trimmed}</span>
        </span>
      );
    }
  }
  return children;
}

function normalizeMarkdown(raw: string): string {
  // Normalize CRLF, non-breaking spaces, and accidental indentation on tables / HRs from LLMs
  const lines = raw.replace(/\r\n/g, '\n').replace(/\u00a0|\u202f/g, ' ').split('\n');
  const out: string[] = [];
  let inCode = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      inCode = !inCode;
      out.push(line);
      continue;
    }
    if (inCode) {
      out.push(line);
      continue;
    }

    const trimmed = line.trim();
    const isTableLine = /^\|.*\|$/.test(trimmed);
    const isHr = /^(-{3,}|\*{3,}|_{3,})$/.test(trimmed);

    if (isTableLine) {
      // Ensure a blank line before a table starts so remark-gfm always parses it
      const prev = out[out.length - 1];
      if (prev !== undefined && prev.trim() !== '' && !/^\|.*\|$/.test(prev.trim())) {
        out.push('');
      }
      out.push(trimmed);
    } else if (isHr) {
      if (out.length > 0 && out[out.length - 1].trim() !== '') out.push('');
      out.push('---');
    } else {
      out.push(line);
    }
  }

  return out.join('\n');
}

export function MarkdownText({ content }: { content: string }) {
  const normalized = normalizeMarkdown(content);
  return (
    <div className="text-[16px] leading-[1.72] text-[var(--text)] space-y-4 break-words">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ children }) => (
            <h1 className="text-[24px] font-semibold tracking-[-0.02em] text-[var(--text)] mt-6 mb-2">
              {children}
            </h1>
          ),
          h2: ({ children }) => (
            <h2 className="text-[20px] font-semibold tracking-[-0.015em] text-[var(--text)] mt-6 mb-2">
              {children}
            </h2>
          ),
          h3: ({ children }) => (
            <h3 className="text-[18px] font-semibold text-[var(--text)] mt-5 mb-1.5">{children}</h3>
          ),
          h4: ({ children }) => (
            <h4 className="text-[16px] font-semibold text-[var(--text)] mt-4 mb-1">{children}</h4>
          ),
          p: ({ children }) => <p className="m-0 leading-[1.72]">{children}</p>,
          ul: ({ children }) => (
            <ul className="list-disc pl-6 space-y-2 my-3 marker:text-[var(--muted)]">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="list-decimal pl-6 space-y-2 my-3 marker:text-[var(--muted)]">{children}</ol>
          ),
          li: ({ children }) => <li className="leading-[1.68]">{children}</li>,
          hr: () => <hr className="my-6 border-t border-[var(--border-strong)]" />,
          blockquote: ({ children }) => (
            <blockquote className="my-4 pl-4 border-l-[3px] border-[var(--accent)] text-[var(--muted)]">
              {children}
            </blockquote>
          ),
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-4 text-[var(--text)] hover:opacity-80"
            >
              {children}
            </a>
          ),
          table: ({ children }) => (
            <div className="my-5 overflow-x-auto rounded-xl border border-[var(--border-strong)] bg-[var(--surface)]">
              <table className="w-full text-left border-collapse text-[14.5px]">{children}</table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="bg-[var(--surface-2)] border-b border-[var(--border-strong)]">
              {children}
            </thead>
          ),
          tbody: ({ children }) => <tbody className="divide-y divide-[var(--border)]">{children}</tbody>,
          tr: ({ children }) => (
            <tr className="hover:bg-[var(--surface-2)]/40 transition-colors">{children}</tr>
          ),
          th: ({ children }) => (
            <th className="px-4 py-3 font-semibold text-[var(--text)] whitespace-nowrap">{children}</th>
          ),
          td: ({ children }) => (
            <td className="px-4 py-3 text-[var(--text)] whitespace-nowrap">
              {renderCellContent(children)}
            </td>
          ),
          pre: ({ children }) => <>{children}</>,
          code: ({ className, children, ...props }: ComponentPropsWithoutRef<'code'>) => {
            const raw = String(children ?? '').replace(/\n$/, '');
            const match = /language-(\w+)/.exec(className || '');
            const isBlock = Boolean(match) || raw.includes('\n');

            if (isBlock) {
              return <CodeBlock lang={match?.[1] || ''} code={raw} />;
            }

            const trimmed = raw.trim();
            if (HEX_COLOR_RE.test(trimmed)) {
              return (
                <code
                  {...props}
                  className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-[var(--surface-2)] border border-[var(--border)] text-[14px] font-mono text-[var(--text)] align-middle"
                >
                  <span
                    className="w-3 h-3 rounded-sm border border-black/20 shrink-0"
                    style={{ backgroundColor: trimmed }}
                  />
                  <span>{trimmed}</span>
                </code>
              );
            }

            return (
              <code
                {...props}
                className="px-1.5 py-0.5 rounded-md bg-[var(--surface-2)] border border-[var(--border)] text-[14px] font-mono text-[var(--text)]"
              >
                {children}
              </code>
            );
          },
        }}
      >
        {normalized}
      </ReactMarkdown>
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';
import { Smile } from 'lucide-react';

interface EmojiPickerProps {
  onSelect: (emoji: string) => void;
}

const EMOJI_GROUPS: ReadonlyArray<{ id: string; label: string; icon: string; items: readonly string[] }> = [
  {
    id: 'smileys',
    label: 'Smileys',
    icon: '😀',
    items: [
      '😀', '😂', '🤣', '😊', '😍', '🥰', '😎', '🤩',
      '🤔', '😅', '😭', '😤', '🤯', '😴', '🥳', '😇',
      '😉', '🙃', '😬', '🫡', '🤝', '🙏', '🔥', '💯',
    ],
  },
  {
    id: 'gestures',
    label: 'Hands',
    icon: '👍',
    items: [
      '👍', '👎', '👌', '✌️', '🤞', '🤟', '👏', '🙌',
      '🫶', '💪', '👋', '🤚', '☝️', '👉', '👀', '🧠',
    ],
  },
  {
    id: 'hearts',
    label: 'Hearts',
    icon: '❤️',
    items: [
      '❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍',
      '💔', '❤️‍🔥', '💖', '✨', '⭐', '🌟', '🎉', '🎊',
    ],
  },
  {
    id: 'work',
    label: 'Work & Tech',
    icon: '💻',
    items: [
      '💻', '🚀', '⚡', '🛠️', '🐛', '✅', '❌', '⚠️',
      '📌', '📎', '📁', '📝', '📊', '🔒', '🔑', '☕',
    ],
  },
];

export function EmojiPicker({ onSelect }: EmojiPickerProps) {
  const [open, setOpen] = useState(false);
  const [activeGroup, setActiveGroup] = useState(EMOJI_GROUPS[0].id);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const current = EMOJI_GROUPS.find((g) => g.id === activeGroup) ?? EMOJI_GROUPS[0];

  return (
    <div ref={wrapRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="Insert emoji"
        aria-label="Insert emoji"
        className={`h-11 w-11 rounded-xl border flex items-center justify-center transition-colors cursor-pointer ${
          open
            ? 'bg-[var(--accent-soft)] border-[var(--border-strong)] text-[var(--text)]'
            : 'bg-[var(--bg)] border-[var(--border-strong)] text-[var(--muted)] hover:text-[var(--text)]'
        }`}
      >
        <Smile className="w-5 h-5" strokeWidth={1.75} />
      </button>

      {open ? (
        <div className="absolute left-0 bottom-13 z-40 w-[296px] max-w-[calc(100vw-2rem)] rounded-2xl bg-[var(--surface)] border border-[var(--border-strong)] shadow-xl overflow-hidden">
          <div className="flex items-center gap-1 px-2 py-2 border-b border-[var(--border)] bg-[var(--surface-2)]/60">
            {EMOJI_GROUPS.map((g) => (
              <button
                key={g.id}
                type="button"
                onClick={() => setActiveGroup(g.id)}
                title={g.label}
                className={`flex-1 h-8 rounded-lg text-[16px] flex items-center justify-center transition-colors cursor-pointer ${
                  activeGroup === g.id
                    ? 'bg-[var(--surface)] border border-[var(--border-strong)]'
                    : 'opacity-70 hover:opacity-100'
                }`}
              >
                {g.icon}
              </button>
            ))}
          </div>

          <div className="p-2.5 grid grid-cols-8 gap-1 max-h-[208px] overflow-y-auto">
            {current.items.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => onSelect(emoji)}
                className="h-8 w-8 rounded-lg text-[19px] flex items-center justify-center hover:bg-[var(--surface-2)] transition-colors cursor-pointer"
              >
                {emoji}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

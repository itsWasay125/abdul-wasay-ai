interface ThinkingIndicatorProps {
  label?: string;
}

export function ThinkingIndicator({ label = 'Thinking' }: ThinkingIndicatorProps) {
  return (
    <div className="inline-flex items-center gap-3 py-1.5 select-none" role="status" aria-live="polite">
      <span className="thinking-bars" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
      <span className="thinking-shimmer text-[15px] font-medium tracking-[-0.01em]">
        {label}
      </span>
    </div>
  );
}

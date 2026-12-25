// Kestra AI's character: a soft robot head with a dark visor, two eyes and a
// teal lip. Redrawn as vector from apps/web/public/kestra-ai-avatar.jpg so it
// stays crisp at icon sizes. Its shades come from --ai-* tokens in styles.css,
// tuned per theme so it stays visible on light and dark backgrounds.
export function AiAvatar({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <span
      className={`ai-avatar${className ? " " + className : ""}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" width={size} height={size}>
        <path
          d="M9.5 1.2H14.5A9.5 9.5 0 0 1 24 10.7V17A5.8 5.8 0 0 1 18.2 22.8H5.8A5.8 5.8 0 0 1 0 17V10.7A9.5 9.5 0 0 1 9.5 1.2Z"
          fill="var(--ai-head)"
        />
        <rect x="1.9" y="9.3" width="20.2" height="9.2" rx="4.2" fill="var(--ai-lip)" />
        <rect x="1.7" y="8.6" width="20.6" height="9" rx="4.2" fill="var(--ai-visor)" />
        <rect x="5.6" y="12.2" width="3.4" height="2.3" rx="1.1" fill="var(--ai-eye)" />
        <rect x="15.05" y="12.2" width="3.4" height="2.3" rx="1.1" fill="var(--ai-eye)" />
      </svg>
    </span>
  );
}

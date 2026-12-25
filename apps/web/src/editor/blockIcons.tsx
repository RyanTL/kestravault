import { Heading1, Heading2, Heading3, Heading4, type LucideIcon, type LucideProps } from "lucide-react";
import type { ComponentType } from "react";
import type { BlockColor } from "./blockActions";

export type BlockIcon = ComponentType<Pick<LucideProps, "size" | "strokeWidth">>;

/** A heading's icon with a toggle's triangle before it. */
const toggled = (Icon: LucideIcon): BlockIcon =>
  function ToggleHeadingIcon({ size = 18, strokeWidth }) {
    return (
      <span className="kv-toggle-icon" style={{ width: size, height: size }}>
        <svg viewBox="0 0 6 8" aria-hidden="true">
          <path d="M0 0l6 4-6 4z" fill="currentColor" />
        </svg>
        <Icon size={Number(size) - 3} strokeWidth={strokeWidth} />
      </span>
    );
  };

/** columns: a box with that many parts. */
const columns = (count: number): BlockIcon =>
  function ColumnsIcon({ size = 18, strokeWidth = 1.5 }) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} aria-hidden="true">
        <rect x="2.5" y="5" width="19" height="14" rx="2.5" />
        {Array.from({ length: count - 1 }, (_, i) => (
          <path key={i} d={`M${2.5 + (19 * (i + 1)) / count} 5v14`} />
        ))}
      </svg>
    );
  };

/** By how many: COLUMNS_ICONS[2] … COLUMNS_ICONS[5]. */
export const COLUMNS_ICONS: Record<number, BlockIcon> = { 2: columns(2), 3: columns(3), 4: columns(4), 5: columns(5) };

/** Two pages with a slash between them. */
export const BreadcrumbIcon: BlockIcon = ({ size = 18, strokeWidth = 1.5 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="2" y="9" width="6.5" height="6" rx="1.6" />
    <path d="M13.8 6.5l-3.6 11" />
    <rect x="15.5" y="9" width="6.5" height="6" rx="1.6" />
  </svg>
);

/** A sum sign in a box: an equation on its own line. */
export const EquationIcon: BlockIcon = ({ size = 18, strokeWidth = 1.5 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="3" width="18" height="18" rx="3" />
    <path d="M15.5 9V7.5h-7l4 4.5-4 4.5h7V15" />
  </svg>
);

/** A square root of x: an equation in a line. */
export const InlineEquationIcon: BlockIcon = ({ size = 18, strokeWidth = 1.5 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2 13.5h2.5l3 6L11 5h11M13.5 10.5l6 7.5M19.5 10.5l-6 7.5" />
  </svg>
);

/** A folder with tabs on top. */
export const TabsIcon: BlockIcon = ({ size = 18, strokeWidth = 1.5 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <path d="M3 9.5h18M9 4v5.5M15 4v5.5" />
  </svg>
);

/** A button with a pointer pressing it. */
export const ButtonIcon: BlockIcon = ({ size = 18, strokeWidth = 1.5 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9 16.5H5A2.5 2.5 0 0 1 2.5 14V8A2.5 2.5 0 0 1 5 5.5h14A2.5 2.5 0 0 1 21.5 8v3.5M6.5 11h5" />
    <path d="m13 12.5 2.8 8 1.7-3.3 3.3-1.7Z" />
  </svg>
);

/** Two arrows going round a line of text: a synced block. */
export const SyncedBlockIcon: BlockIcon = ({ size = 18, strokeWidth = 1.5 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 10V8a3 3 0 0 1 3-3h12M16 2l3 3-3 3M20 14v2a3 3 0 0 1-3 3H5M8 22l-3-3 3-3M9 12h6" />
  </svg>
);

export const ToggleHeading1 = toggled(Heading1);
export const ToggleHeading2 = toggled(Heading2);
export const ToggleHeading3 = toggled(Heading3);
export const ToggleHeading4 = toggled(Heading4);

/** A color in a menu: an "A" in it, or a square of it. */
export const swatch = ({ on, color }: BlockColor) =>
  on === "textColor" ? (
    <span className="kv-bm-swatch mtb-swatch" data-color={color}>
      A
    </span>
  ) : (
    <span className="kv-bm-swatch" data-bg={color} />
  );

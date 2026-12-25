import { useEffect, useState, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

// A page icon is one string: an emoji ("🚀"), a Lucide icon stored as
// "lucide:<PascalName>:<color>" (e.g. "lucide:Rocket:blue"), or an image: an
// http(s) URL or one of the workspace's files ("/api/files/…"), as standard
// custom icons come in from an import.

export const ICON_COLORS: { id: string; label: string; hex: string | null }[] = [
  { id: "default", label: "Default", hex: null },
  { id: "gray", label: "Gray", hex: "#91918e" },
  { id: "brown", label: "Brown", hex: "#a27763" },
  { id: "orange", label: "Orange", hex: "#d9730d" },
  { id: "yellow", label: "Yellow", hex: "#cb912f" },
  { id: "green", label: "Green", hex: "#448361" },
  { id: "blue", label: "Blue", hex: "#337ea9" },
  { id: "purple", label: "Purple", hex: "#9065b0" },
  { id: "pink", label: "Pink", hex: "#c14c8a" },
  { id: "red", label: "Red", hex: "#d44c47" },
];

export function parseIcon(icon: string): { name: string; color: string } | null {
  if (!icon.startsWith("lucide:")) return null;
  const [, name = "", color = "default"] = icon.split(":");
  return { name, color };
}

export const lucideIcon = (name: string, color: string) => `lucide:${name}:${color}`;

// Text form for places that can only show a string (the browser tab title,
// notifications): emoji as-is, icons dropped.
export const isImageIcon = (icon: string) => /^(https?:\/\/|\/api\/files\/|\/form\/)/.test(icon);

export const iconText = (icon: string | null | undefined) => (icon && !parseIcon(icon) && !isImageIcon(icon) ? icon : "");

export const colorHex = (id: string) => ICON_COLORS.find((c) => c.id === id)?.hex ?? null;

type IconMap = Record<string, LucideIcon>;
let loaded: IconMap | null = null;
let loading: Promise<IconMap> | null = null;
export function loadIcons(): Promise<IconMap> {
  if (loaded) return Promise.resolve(loaded);
  loading ??= import("./iconSet").then((m) => (loaded = m.icons as IconMap));
  return loading;
}

/** The icon set if it has loaded, else null (for code that can't wait). */
export const loadedIcons = (): IconMap | null => loaded;

export function useIcons(enabled = true): IconMap | null {
  const [icons, setIcons] = useState(loaded);
  useEffect(() => {
    if (enabled && !icons) void loadIcons().then(setIcons);
  }, [enabled, icons]);
  return icons;
}

export function LucideByName(props: { name: string; color: string; size: number; strokeWidth?: number }) {
  const icons = useIcons();
  const Icon = icons?.[props.name];
  if (!Icon) return <span style={{ display: "inline-block", width: props.size, height: props.size }} />;
  return <Icon size={props.size} strokeWidth={props.strokeWidth ?? 2} color={colorHex(props.color) ?? "currentColor"} />;
}

// Renders a page's icon at `size` px, or `fallback` when the page has none.
export function PageIcon(props: { icon: string | null | undefined; size: number; fallback?: ReactNode }) {
  if (!props.icon) return <>{props.fallback ?? null}</>;
  const lucide = parseIcon(props.icon);
  if (lucide) return <LucideByName name={lucide.name} color={lucide.color} size={props.size} strokeWidth={1.8} />;
  if (isImageIcon(props.icon))
    return <img className="page-icon-img" src={props.icon} alt="" width={props.size} height={props.size} draggable={false} />;
  return <>{props.icon}</>;
}

// "High contrast" (Settings → General): kept on this device, and applied as an attribute the styles look for.

const KEY = "kv-contrast";
export const highContrast = (): boolean => localStorage.getItem(KEY) === "high";

export function setHighContrast(on: boolean): void {
  if (on) localStorage.setItem(KEY, "high");
  else localStorage.removeItem(KEY);
  applyContrast();
}

export function applyContrast(): void {
  if (highContrast()) document.documentElement.dataset.contrast = "high";
  else delete document.documentElement.dataset.contrast;
}

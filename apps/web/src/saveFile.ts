import { inIosApp } from "./iosApp";

/** Give someone a file the app made: a download, or on the iPhone the share sheet (Save to Files). */
export async function saveFile(name: string, data: BlobPart, type: string): Promise<void> {
  const file = new File([data], name, { type });
  // The iPhone app's web view can't download.
  if (inIosApp() && navigator.canShare?.({ files: [file] })) return void (await navigator.share({ files: [file] }).catch(() => {}));
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// Hands a file to the browser (or the desktop app) to save on this computer, in its Downloads
// folder or wherever the person picks.

/** Saves `data` on this computer as `name`. */
export function saveToComputer(data: Blob, name: string) {
  // A link to the file's own address won't do: the desktop app keeps its window from going to
  // other addresses, which cancels the download. A blob: link belongs to Dementa OS itself.
  const url = URL.createObjectURL(data);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Give the download time to start before letting go of the file.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

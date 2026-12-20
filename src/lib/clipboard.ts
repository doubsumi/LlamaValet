/**
 * Copy text to the system clipboard.
 * Prefers the async Clipboard API; falls back to a hidden textarea + execCommand
 * (WebView2 on `http://tauri.localhost` is not always a secure context).
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the legacy path
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "0";
    ta.style.left = "0";
    ta.style.opacity = "0";
    ta.style.pointerEvents = "none";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

/** Bing search URL for a registered model name (e.g. `Qwen2.5-7B-Instruct-Q4_K_M`). */
export function modelSearchUrl(name: string): string {
  return `https://www.bing.com/search?q=${encodeURIComponent(`GGUF ${name}`)}`;
}

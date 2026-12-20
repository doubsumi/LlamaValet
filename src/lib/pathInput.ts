/**
 * Heuristic validation for a directory path typed into a scan-root field.
 *
 * This runs in the WebView (no filesystem permission), so it can only reject values that
 * are *clearly* not directories — URLs, executable/model files, illegal Windows path
 * characters, and relative paths. It returns a normalized Windows-style path, or `null`
 * when the input should not be accepted. The native folder picker is always a safe source.
 *
 * Kept as a pure function so the rules are easy to reason about and unit-test.
 */
export function normalizeDirInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Reject URL / URI schemes (http://, https://, file://, mailto: etc.).
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) return null;

  // Reject Windows-illegal characters (control chars and < > " | ? *).
  // The drive colon (C:\) is allowed and handled by the absolute-path check below.
  if (/[<>"|?*\x00-\x1f]/.test(trimmed)) return null;

  // Normalize separators to backslash for consistent parsing.
  let path = trimmed.replace(/\//g, "\\");

  // Must be an absolute Windows path: a drive letter (C:\...) or a UNC share (\\server\share).
  const hasDrive = /^[A-Za-z]:\\/.test(path);
  const hasUnc = /^\\\\[^\\]+\\[^\\]+/.test(path);
  if (!hasDrive && !hasUnc) return null;

  // Reject obvious file names (a final segment with a known file extension).
  // A directory may contain dots, so only common file extensions are treated as files.
  const lastSegment = path.split("\\").filter(Boolean).pop() ?? "";
  if (
    /\.(gguf|exe|bin|txt|json|md|log|dll|zip|7z|rar|safetensors|pt|onnx|dat|cfg|ini|yaml|yml|csv|xml|pdf)$/i.test(
      lastSegment,
    )
  ) {
    return null;
  }

  // Trim trailing separators, but keep a drive root (C:\).
  while (path.length > 3 && /\\$/.test(path)) {
    path = path.slice(0, -1);
  }
  if (/^[A-Za-z]:$/.test(path)) return `${path}\\`;
  return path;
}

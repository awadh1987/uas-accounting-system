/**
 * Bounded Timeout Wrapper for External AI / Gemini Calls (QAT-MED-015)
 */

export const DEFAULT_GEMINI_TIMEOUT_MS = 25_000;

export async function withGeminiTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number = DEFAULT_GEMINI_TIMEOUT_MS,
  label = "Gemini API request"
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

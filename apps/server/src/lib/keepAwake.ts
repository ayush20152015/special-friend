/**
 * Render's free web services sleep after ~15 minutes without inbound traffic, and a sleeping server makes
 * Telegram wait (and retry) while it boots. Calling our own public /health every few minutes counts as
 * inbound traffic, so the instance stays up without depending on an external timer. One free service
 * running all month (~744 h) fits Render's 750 free instance hours.
 */
export function startKeepAwake(publicUrl: string, intervalMs: number, fetchImpl: typeof fetch = fetch) {
  const url = `${publicUrl.replace(/\/$/, "")}/health`;
  let failures = 0;
  const t = setInterval(async () => {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`status ${res.status}`);
      if (failures) console.log(`[keep-awake] ok again after ${failures} failure(s)`);
      failures = 0;
    } catch (err) {
      failures++;
      console.warn(`[keep-awake] ping failed (${failures}): ${(err as Error).message}`);
    }
  }, intervalMs);
  t.unref?.();
  return () => clearInterval(t);
}

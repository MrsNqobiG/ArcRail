/**
 * Ask each Arc node in turn and take the first answer. Some public nodes refuse some reads (dRPC's free plan caps log
 * searches at 100 blocks), and one refusal must not slow or stop the desk when another node answers.
 * Throws only when every node fails, so callers that must fail closed still do.
 */
export async function firstAnswer<T>(tries: readonly (() => Promise<T>)[]): Promise<T> {
  for (const t of tries) {
    try {
      return await t();
    } catch {
      // next node
    }
  }
  throw new Error("No Arc node answered.");
}

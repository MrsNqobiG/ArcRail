/**
 * Ask each Arc node in turn and take the first answer. Some public nodes refuse some reads (dRPC's free plan caps log
 * searches at 100 blocks), and a refusal from one node must not stop the app when another node answers.
 * Pure: the caller passes one function per node. Throws only when every node fails, so a caller that must
 * refuse to send when the chain cannot be read still does.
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

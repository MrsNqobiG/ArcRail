/**
 * Browser only: shows Circle's card top-up widget (sandbox). This is the one file besides the engine that may load
 * the kit, and guard.test.ts keeps it narrow: no key, no signer, no money call. The session it shows is minted on
 * the server. Anything the widget reports is a hint for the screen; whether money arrived is read from Arc.
 */
export interface TopUpWidget {
  close(): void;
}
export type TopUpEvent = "ready" | "submitted" | "settled" | "not-completed" | "expired" | "error";

export async function showTopUp(p: { session: unknown; widgetBaseUrl: string; container: HTMLElement; onEvent: (e: TopUpEvent, code?: string) => void }): Promise<TopUpWidget> {
  const { AppKit } = await import("@circle-fin/app-kit");
  const kit = new AppKit({ disableAnalytics: true, disableErrorReporting: true, onramp: { widgetBaseUrl: p.widgetBaseUrl } } as never);
  return kit.onramp.mountIframe({
    session: p.session as never,
    container: p.container,
    onInitializationSuccess: () => p.onEvent("ready"),
    onInitializationError: (e: { code?: string }) => p.onEvent("error", e.code),
    onDepositSubmitted: () => p.onEvent("submitted"),
    onDepositSettled: () => p.onEvent("settled"),
    onDepositNotCompleted: (e: { code?: string }) => p.onEvent("not-completed", e.code),
    onSessionExpired: () => p.onEvent("expired"),
  } as never) as TopUpWidget;
}

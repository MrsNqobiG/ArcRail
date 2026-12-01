import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { call, useLoad } from "../call.ts";
import { showUsdc } from "../core/format.ts";
import { showTopUp, type TopUpEvent, type TopUpWidget } from "../engine/onramp.widget.ts";
import { Button, Card, Notice, Shell } from "../ui.tsx";

export const Route = createFileRoute("/top-up")({ component: TopUp });

interface View {
  address: string | null;
  walletProblem: string | null;
  ready: boolean;
  widgetBaseUrl: string;
  arcWei: string | null;
}

const WORDS: Record<TopUpEvent, string> = {
  ready: "",
  submitted: "Circle has your test payment. In the sandbox it does not confirm by itself: watch your wallet balance below.",
  settled: "Circle says the money was sent. It counts once your wallet balance below goes up.",
  "not-completed": "The top-up was not completed.",
  expired: "This session ran out. Start again.",
  error: "The widget could not start.",
};

function TopUp() {
  const { data, error } = useLoad<View>("topUpView", {}, 8000);
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<TopUpWidget | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [startWei, setStartWei] = useState<string | null>(null);

  const [wrongHost, setWrongHost] = useState(false);

  useEffect(() => {
    setWrongHost(window.location.hostname !== "localhost");
    return () => widget.current?.close();
  }, []);

  async function start() {
    if (!data || !box.current) return;
    setBusy(true);
    setProblem(null);
    setHint(null);
    widget.current?.close();
    try {
      const { session } = await call<{ session: unknown }>("topUpSession");
      setStartWei(data.arcWei);
      setOpen(true);
      widget.current = await showTopUp({
        session,
        widgetBaseUrl: data.widgetBaseUrl,
        container: box.current,
        onEvent: (e, code) => {
          setHint(WORDS[e] ? `${WORDS[e]}${code ? ` (${code})` : ""}` : null);
          if (e === "expired" || e === "error") stop();
        },
      });
    } catch (e) {
      setOpen(false);
      setProblem(e instanceof Error ? e.message : "The top-up could not start.");
    } finally {
      setBusy(false);
    }
  }
  function stop() {
    widget.current?.close();
    widget.current = null;
    setOpen(false);
  }

  const arrived = data?.arcWei && startWei && BigInt(data.arcWei) > BigInt(startWei) ? (BigInt(data.arcWei) - BigInt(startWei)).toString() : null;

  return (
    <Shell>
      <h1 className="mb-2 font-display text-3xl font-semibold">Top up by card</h1>
      <p className="mb-5 text-sm text-mist">Buy test USDC with a test card through Circle. This is Circle's sandbox: no real money moves.</p>
      {error && <Notice tone="bad">{error}</Notice>}
      {data && (
        <div className="space-y-5">
          {data.walletProblem && <Notice tone="warn">{data.walletProblem}</Notice>}
          {wrongHost && (
            <Notice tone="warn">
              Circle's widget only opens when this page is reached as "localhost".{" "}
              <a className="underline" href={`http://localhost:${window.location.port}/top-up`}>
                Open this page on localhost
              </a>
              . It is the same app on this computer.
            </Notice>
          )}
          {!data.ready && !data.walletProblem && (
            <Notice tone="warn">No Circle key for card top-ups is set up yet. Create a testnet key on Circle's Onramp Kit page and add it to the .env file as CIRCLE_ONRAMP_API_KEY.</Notice>
          )}
          <Card>
            <dl className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <dt className="text-sm text-mist">In your Arc wallet now (read from Arc)</dt>
                <dd className="mt-1 font-display text-3xl font-semibold">
                  {showUsdc(data.arcWei)} <span className="text-lg text-mist">USDC</span>
                </dd>
              </div>
              {open ? (
                <Button quiet onClick={stop}>
                  Close the widget
                </Button>
              ) : (
                <Button onClick={start} disabled={busy || !data.ready || wrongHost}>
                  {busy ? "Starting…" : "Start a top-up"}
                </Button>
              )}
            </dl>
            <p className="mt-3 text-xs text-haze">
              The money can only go to your own wallet. You type the test card details into Circle's widget yourself; this app never sees them.
            </p>
            {arrived && (
              <div className="mt-4">
                <Notice tone="good">Arrived on Arc: your wallet went up by {showUsdc(arrived)} USDC since you started.</Notice>
              </div>
            )}
            {hint && !arrived && (
              <div className="mt-4">
                <Notice tone="warn">{hint}</Notice>
              </div>
            )}
            {problem && (
              <div className="mt-4">
                <Notice tone="bad">{problem}</Notice>
              </div>
            )}
          </Card>
          <div ref={box} className={open ? "h-[720px] w-full overflow-hidden rounded-plate border border-border bg-void" : "hidden"} />
        </div>
      )}
    </Shell>
  );
}

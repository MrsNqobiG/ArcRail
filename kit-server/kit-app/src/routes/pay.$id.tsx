import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { showUsdc } from "../core/format.ts";
import type { PayRequest } from "../core/state.ts";
import { useLoad } from "../call.ts";
import { Button, Card, Notice, Pill, Shell } from "../ui.tsx";

export const Route = createFileRoute("/pay/$id")({ component: Pay });

interface View {
  request: PayRequest | null;
  address?: string;
  qr?: string;
  explorer?: string;
  walletCall?: { to: string; data: string; chain: { chainId: string } & Record<string, unknown> };
}
type Provider = { request(a: { method: string; params?: unknown[] }): Promise<unknown> };

function Copy({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button quiet type="button" onClick={() => navigator.clipboard.writeText(text).then(() => setDone(true))}>
      {done ? "Copied" : label}
    </Button>
  );
}

function Pay() {
  const { id } = Route.useParams();
  const { data, error } = useLoad<View>("requestView", { id }, 4000);
  const [walletNote, setWalletNote] = useState<string | null>(null);

  /** The customer's own wallet pays. One call to Arc's Memo contract carries the money and the reference. */
  async function payWithWallet() {
    const eth = (window as unknown as { ethereum?: Provider }).ethereum;
    if (!eth || !data?.walletCall) {
      setWalletNote("No browser wallet found. Use the address and reference instead.");
      return;
    }
    try {
      const [from] = (await eth.request({ method: "eth_requestAccounts" })) as string[];
      const chain = data.walletCall.chain;
      try {
        await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: chain.chainId }] });
      } catch {
        // The wallet does not know Arc testnet yet: offer to add it.
        await eth.request({ method: "wallet_addEthereumChain", params: [chain] });
      }
      await eth.request({
        method: "eth_sendTransaction",
        params: [{ from, to: data.walletCall.to, data: data.walletCall.data, value: "0x0" }],
      });
      setWalletNote("Sent from your wallet. This page turns to Paid in a few seconds.");
    } catch (e) {
      setWalletNote(e instanceof Error ? e.message.slice(0, 160) : "The wallet did not send the payment.");
    }
  }

  const r = data?.request;
  return (
    <Shell>
      {error && <Notice tone="bad">{error}</Notice>}
      {data && !r && <Notice tone="warn">This payment request does not exist.</Notice>}
      {r && data && (
        <div className="space-y-5">
          <section className="rounded-panel border border-border bg-night p-6 text-center">
            <p className="text-sm text-mist">{r.note || "Payment request"}</p>
            <p className="mt-1 font-display text-5xl font-semibold">
              {showUsdc(r.wei)} <span className="text-2xl text-mist">USDC</span>
            </p>
            <div className="mt-3">
              <Pill status={r.status} />
            </div>
            {r.status === "paid" && r.txHash && (
              <p className="mt-4 text-sm">
                Paid.{" "}
                <a
                  className="text-sky underline"
                  href={`${data.explorer}/tx/${r.txHash}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  See the proof on Arc
                </a>
              </p>
            )}
            {r.status === "wrong-amount" && (
              <div className="mt-4">
                <Notice tone="warn">
                  A payment with this reference arrived for {showUsdc(r.paidWei)} USDC, not {showUsdc(r.wei)}.
                </Notice>
              </div>
            )}
          </section>

          {r.status === "open" && (
            <Card title="How to pay">
              <div className="flex flex-col items-center gap-5 sm:flex-row sm:items-start">
                {data.qr && (
                  <img
                    src={data.qr}
                    alt="QR code of the wallet address"
                    width={180}
                    height={180}
                    className="rounded-xl bg-white p-2"
                  />
                )}
                <div className="min-w-0 flex-1 space-y-4">
                  <div>
                    <p className="text-xs text-haze">Send USDC on Arc testnet to</p>
                    <p className="break-all font-mono text-sm">{data.address}</p>
                  </div>
                  <div>
                    <p className="text-xs text-haze">Reference (memo)</p>
                    <p className="font-mono text-lg">{r.ref}</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" onClick={payWithWallet}>
                      Pay with browser wallet
                    </Button>
                    <Copy text={data.address ?? ""} label="Copy address" />
                    <Copy text={r.ref} label="Copy reference" />
                  </div>
                  {walletNote && <Notice tone="warn">{walletNote}</Notice>}
                </div>
              </div>
              <p className="mt-4 text-xs text-haze">
                A payment without the reference still arrives, but shows on Home as money in without a
                reference.
              </p>
            </Card>
          )}
        </div>
      )}
    </Shell>
  );
}

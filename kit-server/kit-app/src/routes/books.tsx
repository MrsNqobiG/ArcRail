import { createFileRoute, Link } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { call, useLoad, useMoneyAction } from "../call.ts";
import { shortAddress, showUsdc } from "../core/format.ts";
import type { MoneyAction } from "../core/state.ts";
import { Button, Card, Choice, Field, Notice, Pill, Rows, SecondLook, Select, Shell, Steps } from "../ui.tsx";

export const Route = createFileRoute("/books")({ component: BooksPage });

interface Contact {
  id: string;
  name: string;
  kind: "customer" | "supplier";
  wallet?: string;
}
interface Doc {
  id: string;
  number: string;
  contact: string;
  description: string;
  totalWei: string;
  owedWei: string;
  status: string;
  dueDate: string;
  payable?: boolean;
  requestId?: string | null;
  txHash?: string | null;
  refundableWei?: string;
  held?: string | null;
}
interface View {
  contacts: Contact[];
  invoices: Doc[];
  bills: Doc[];
}
type Result = { ok: true; action: MoneyAction } | { ok: false; message: string };
type PayCheck = { ok: true; id: string; billId?: string; number?: string; to?: string; wei: string; feeWei?: string | null; screen?: { decision: string; reasons: string[] }; count?: number; bills?: { number: string; to: string; wei: string }[] } | { ok: false; message: string };

const WORDS: Record<string, string> = { awaiting_payment: "Waiting", partly_paid: "Part paid", paid: "Paid", overdue: "Overdue", void: "Void", draft: "Draft" };
const TONE: Record<string, string> = { paid: "paid", void: "failed", overdue: "checking", partly_paid: "checking", draft: "open", awaiting_payment: "open" };

function BooksPage() {
  const { data, error: loadError, reload } = useLoad<View>("booksView", {}, 15000);
  const [tab, setTab] = useState<"invoices" | "bills" | "contacts">("invoices");
  const [f, setF] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [pending, setPending] = useState<{ action: string; body: Record<string, unknown> & { id: string }; check: Extract<PayCheck, { ok: true }> } | null>(null);
  const [done, setDone] = useState<MoneyAction | null>(null);
  const [checking, setChecking] = useState(false);
  const [looked, setLooked] = useState(false);
  const [refundFor, setRefundFor] = useState<string | null>(null);
  const { steps, busy, run } = useMoneyAction<Result>();
  const set = (k: string) => (e: { target: { value: string } }) => setF((v) => ({ ...v, [k]: e.target.value }));

  async function attempt<T>(fn: () => Promise<T>): Promise<T | null> {
    setError(null);
    setNote(null);
    try {
      return await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
      return null;
    }
  }
  async function save(action: string, body: Record<string, unknown>, said: string) {
    const r = await attempt(() => call<{ ok: boolean; message?: string; number?: string }>(action, body));
    if (!r) return;
    if (r.ok === false) return setError(r.message ?? "Refused.");
    setNote(said + (r.number ? " " + r.number : ""));
    setF({});
    reload();
  }
  async function check(action: string, body: Record<string, unknown>, confirmAction: string) {
    setDone(null);
    setLooked(false);
    setChecking(true);
    const c = await attempt(() => call<PayCheck>(action, body));
    setChecking(false);
    if (!c) return;
    if (!c.ok) return setError(c.message);
    setPending({ action: confirmAction, body: { ...body, id: c.id }, check: c });
  }
  async function confirm() {
    if (!pending) return;
    const r = await attempt(() => run(pending.action, { ...pending.body, reviewed: looked }));
    setRefundFor(null);
    setPending(null);
    setPicked([]);
    if (r?.ok) setDone(r.action);
    else if (r) setError(r.message);
    reload();
  }
  async function payLink(id: string) {
    const r = await attempt(() => call<{ ok: true; requestId: string } | { ok: false; message: string }>("invoiceLink", { id }));
    if (!r) return;
    if (!r.ok) return setError(r.message);
    reload();
  }

  const customers = data?.contacts.filter((c) => c.kind === "customer") ?? [];
  const suppliers = data?.contacts.filter((c) => c.kind === "supplier") ?? [];
  const owing = data?.bills.filter((b) => b.status === "awaiting_payment") ?? [];

  return (
    <Shell>
      <h1 className="mb-2 font-display text-3xl font-semibold">Books</h1>
      <p className="mb-5 text-sm text-mist">
        Invoices you send, bills you pay, and who they are with. The numbers feed your <Link to="/reports" className="text-sky underline">reports</Link>.
      </p>
      {loadError && <Notice tone="bad">{loadError}</Notice>}
      {!data && !loadError && <p className="text-mist">Loading your books…</p>}
      {data && (
        <div className="space-y-5">
          <Choice label="Section" value={tab} onChange={setTab} options={[["invoices", "Invoices"], ["bills", "Bills"], ["contacts", "People"]]} />
          {error && <Notice tone="bad">{error}</Notice>}
          {note && <Notice tone="good">{note}</Notice>}

          {checking && <Notice tone="warn">Checking the payment and its fee. This takes a few seconds…</Notice>}
          {pending && !busy && (
            <Card title="Check before you pay">
              <Rows
                rows={[
                  ["You pay", <span className="text-lg">{showUsdc(pending.check.wei)} USDC</span>],
                  ...(pending.check.bills
                    ? pending.check.bills.map((b) => [b.number, `${showUsdc(b.wei)} USDC to ${shortAddress(b.to)}`] as const)
                    : ([[pending.check.number ?? "Bill", `to ${shortAddress(pending.check.to ?? "")}`], ["Network fee (estimate)", pending.check.feeWei ? `${showUsdc(pending.check.feeWei)} USDC` : "unknown"]] as const)),
                ]}
              />
              <SecondLook screen={pending.check.screen} ticked={looked} onTick={setLooked} />
              {pending.check.bills && <p className="mt-3 text-xs text-haze">These go out together in one Arc transaction. Either all of them are paid or none is.</p>}
              <div className="mt-5 flex flex-wrap gap-3">
                <Button onClick={confirm} disabled={pending.check.screen?.decision === "review" && !looked}>
                  {pending.action === "refundPay" ? "Refund now" : "Pay now"}
                </Button>
                <Button quiet onClick={() => setPending(null)}>
                  Back
                </Button>
              </div>
              <p className="mt-3 text-xs text-haze">A payment on Arc cannot be undone.</p>
            </Card>
          )}
          {busy && (
            <Card title="Paying">
              <Steps steps={steps} />
            </Card>
          )}
          {done && (
            <Card>
              <div className="space-y-3">
                <div className="flex items-center gap-3">
                  <Pill status={done.status} />
                  <span className="text-lg">{showUsdc(done.wei)} USDC</span>
                </div>
                <Steps steps={steps} />
                {done.status === "failed" && <Notice tone="bad">Not paid: {done.reason}</Notice>}
                {done.status === "checking" && <Notice tone="warn">{done.reason} Check the wallet before trying again.</Notice>}
                {done.explorerUrl && (
                  <a href={done.explorerUrl} target="_blank" rel="noreferrer">
                    <Button quiet>See it on Arc</Button>
                  </a>
                )}
              </div>
            </Card>
          )}

          {tab === "invoices" && (
            <>
              <Card title="New invoice">
                <form
                  className="space-y-4"
                  onSubmit={(e: FormEvent) => {
                    e.preventDefault();
                    void save("invoiceAdd", { contactId: f.customer || customers[0]?.id, description: f.invWhat ?? "", amount: f.invAmount ?? "" }, "Invoice issued:");
                  }}
                >
                  {customers.length === 0 ? (
                    <p className="text-sm text-haze">Add a customer under People first.</p>
                  ) : (
                    <Select id="customer" label="Customer" value={f.customer || customers[0]!.id} onChange={set("customer")}>
                      {customers.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </Select>
                  )}
                  <Field id="invWhat" label="What it is for" value={f.invWhat ?? ""} onChange={set("invWhat")} required />
                  <Field id="invAmount" label="Amount in USDC" inputMode="decimal" placeholder="0.50" value={f.invAmount ?? ""} onChange={set("invAmount")} hint="A pay link can ask for at most 1 USDC on testnet." required />
                  <Button type="submit" disabled={customers.length === 0}>
                    Issue invoice
                  </Button>
                </form>
              </Card>
              <Card title="Invoices">
                {data.invoices.length === 0 ? (
                  <p className="text-sm text-haze">None yet.</p>
                ) : (
                  <ul className="divide-y divide-border">
                    {data.invoices.map((d) => (
                      <li key={d.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">
                            {d.number} · {d.contact}
                          </span>
                          <span className="text-xs text-haze">{d.description}</span>
                        </span>
                        <span className="tabular-nums">{showUsdc(d.totalWei)}</span>
                        <Pill status={TONE[d.status] ?? "open"} label={WORDS[d.status] ?? d.status} />
                        {d.requestId && d.payable && (
                          <Link to="/pay/$id" params={{ id: d.requestId }} className="text-sky underline">
                            Pay page
                          </Link>
                        )}
                        {d.payable && !d.requestId && (
                          <Button quiet onClick={() => payLink(d.id)}>
                            Make pay link
                          </Button>
                        )}
                        {d.refundableWei && d.refundableWei !== "0" && refundFor !== d.id && (
                          <Button quiet onClick={() => setRefundFor(d.id)}>
                            Refund
                          </Button>
                        )}
                        {refundFor === d.id && (
                          <form
                            className="flex w-full flex-wrap items-end gap-3"
                            onSubmit={(e) => {
                              e.preventDefault();
                              void check("refundCheck", { invoiceId: d.id, amount: f.refund ?? "" }, "refundPay");
                            }}
                          >
                            <div className="min-w-40 flex-1">
                              <Field id={"refund-" + d.id} label={"Refund how much? Up to " + showUsdc(d.refundableWei ?? "0") + " USDC"} inputMode="decimal" value={f.refund ?? ""} onChange={set("refund")} required />
                            </div>
                            <Button quiet type="submit" disabled={busy || checking}>
                              Check refund
                            </Button>
                            <Button quiet type="button" onClick={() => setRefundFor(null)}>
                              Cancel
                            </Button>
                          </form>
                        )}
                        {d.payable && d.status !== "partly_paid" && (
                          <Button quiet onClick={() => save("invoiceVoid", { id: d.id }, "Voided:")}>
                            Void
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </>
          )}

          {tab === "bills" && (
            <>
              <Card title="New bill">
                <form
                  className="space-y-4"
                  onSubmit={(e: FormEvent) => {
                    e.preventDefault();
                    void save("billAdd", { contactId: f.supplier || suppliers[0]?.id, description: f.billWhat ?? "", amount: f.billAmount ?? "", approve: f.billDraft !== "draft" }, "Bill saved:");
                  }}
                >
                  {suppliers.length === 0 ? (
                    <p className="text-sm text-haze">Add a supplier under People first.</p>
                  ) : (
                    <Select id="supplier" label="Supplier" value={f.supplier || suppliers[0]!.id} onChange={set("supplier")}>
                      {suppliers.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </Select>
                  )}
                  <Field id="billWhat" label="What it is for" value={f.billWhat ?? ""} onChange={set("billWhat")} required />
                  <Field id="billAmount" label="Amount in USDC" inputMode="decimal" placeholder="0.40" value={f.billAmount ?? ""} onChange={set("billAmount")} required />
                  <Select id="billDraft" label="Save as" value={f.billDraft ?? "approved"} onChange={set("billDraft")}>
                    <option value="approved">Approved, ready to pay</option>
                    <option value="draft">Draft, to approve later</option>
                  </Select>
                  <Button type="submit" disabled={suppliers.length === 0}>
                    Save bill
                  </Button>
                </form>
              </Card>
              <Card title="Bills">
                {data.bills.length === 0 ? (
                  <p className="text-sm text-haze">None yet.</p>
                ) : (
                  <ul className="divide-y divide-border">
                    {data.bills.map((d) => (
                      <li key={d.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
                        {d.status === "awaiting_payment" && !d.held && (
                          <input
                            type="checkbox"
                            aria-label={"Include " + d.number + " in a batch"}
                            checked={picked.includes(d.id)}
                            onChange={(e) => setPicked((p) => (e.target.checked ? [...p, d.id] : p.filter((x) => x !== d.id)))}
                            className="h-5 w-5"
                          />
                        )}
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">
                            {d.number} · {d.contact}
                          </span>
                          <span className="text-xs text-haze">{d.description}</span>
                        </span>
                        <span className="tabular-nums">{showUsdc(d.totalWei)}</span>
                        <Pill status={TONE[d.status] ?? "open"} label={WORDS[d.status] ?? d.status} />
                        {d.status === "draft" && (
                          <Button quiet onClick={() => save("billApprove", { id: d.id }, "Approved:")}>
                            Approve
                          </Button>
                        )}
                        {d.status === "awaiting_payment" && !d.held && (
                          <Button quiet disabled={busy} onClick={() => check("billPayCheck", { billId: d.id }, "billPay")}>
                            Pay
                          </Button>
                        )}
                        {d.status === "awaiting_payment" && d.held && (
                          <div className="w-full rounded-xl bg-dusk px-4 py-3 text-ember">
                            <p>{d.held}</p>
                            <div className="mt-2">
                              <Button quiet onClick={() => save("billRelease", { id: d.id }, "Hold cleared. You can pay this bill again.")}>
                                I checked: it was not paid
                              </Button>
                            </div>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {owing.length > 1 && (
                  <div className="mt-4">
                    <Button quiet disabled={busy || picked.length < 2} onClick={() => check("batchCheck", { billIds: picked }, "batchPay")}>
                      Pay the {picked.length || ""} ticked bills together
                    </Button>
                    <p className="mt-2 text-xs text-haze">Up to 1 USDC in all. Tick two or more bills.</p>
                  </div>
                )}
              </Card>
            </>
          )}

          {tab === "contacts" && (
            <>
              <Card title="Add a person or business">
                <form
                  className="space-y-4"
                  onSubmit={(e: FormEvent) => {
                    e.preventDefault();
                    void save("contactAdd", { name: f.cName ?? "", kind: f.cKind ?? "customer", wallet: f.cWallet ?? "" }, "Added.");
                  }}
                >
                  <Field id="cName" label="Name" value={f.cName ?? ""} onChange={set("cName")} required />
                  <Select id="cKind" label="They are a" value={f.cKind ?? "customer"} onChange={set("cKind")}>
                    <option value="customer">Customer (pays you)</option>
                    <option value="supplier">Supplier (you pay them)</option>
                  </Select>
                  <Field id="cWallet" label="Their wallet address (needed to pay a supplier)" placeholder="0x…" value={f.cWallet ?? ""} onChange={set("cWallet")} autoComplete="off" spellCheck={false} />
                  <Button type="submit">Add</Button>
                </form>
              </Card>
              <Card title="People">
                {data.contacts.length === 0 ? (
                  <p className="text-sm text-haze">None yet.</p>
                ) : (
                  <ul className="divide-y divide-border">
                    {data.contacts.map((c) => (
                      <li key={c.id} className="flex items-center gap-3 py-3 text-sm">
                        <span className="flex-1">{c.name}</span>
                        <span className="text-xs text-haze">{c.kind === "customer" ? "Customer" : "Supplier"}</span>
                        {c.wallet && <span className="font-mono text-xs text-haze">{shortAddress(c.wallet)}</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </>
          )}
        </div>
      )}
    </Shell>
  );
}

/**
 * A map of the desk's own source code, drawn on the screen under "How it's built".
 *
 * Pure data. No runtime import from any server module, so nothing here pulls server code
 * into the browser. `parts.test.ts` fails if a source file is missing from this map or
 * if a function named here no longer exists in its file.
 */
import type { StageId } from "./stages";

export type LayerId =
  "screen" | "routes" | "api" | "engine" | "guards" | "proof" | "network" | "checks";

export interface Layer {
  id: LayerId;
  label: string;
  /** Where this layer runs. */
  where: string;
}

export const LAYERS: readonly Layer[] = [
  { id: "screen", label: "What you see", where: "In your browser" },
  { id: "routes", label: "Web addresses", where: "Browser and server" },
  { id: "api", label: "Front doors", where: "Desk server" },
  { id: "engine", label: "Money movers and books", where: "Desk server" },
  { id: "guards", label: "Safety rules", where: "Desk server" },
  { id: "proof", label: "Proof", where: "Desk server, or any computer offline" },
  { id: "network", label: "Outside connections", where: "Desk server to Arc and Circle" },
  { id: "checks", label: "Tests and tools", where: "Your machine" },
];

export interface Fn {
  name: string;
  does: string;
  /** The file it is defined in. Needed only when the part has more than one file. */
  file?: string;
}

export interface Part {
  id: string;
  layer: LayerId;
  name: string;
  /** One plain sentence. */
  does: string;
  files: string[];
  fns: Fn[];
  /** Ids of parts this one uses: its imports, plus the API for the screen. */
  calls: string[];
  /** Rail stages this part takes part in. */
  stages: StageId[];
  key?: "signs" | "reads";
  /**
   * Gitignored files that hold this part's secrets. The map shows their lines with every
   * value hidden on the server; they are never quoted as source.
   */
  secrets?: string[];
  network?: boolean;
  /** No network, no clock, no key: same input, same answer. */
  pure?: boolean;
}

/** Words the map uses, shown under its title. */
export const GLOSSARY: readonly { word: string; means: string }[] = [
  { word: "Arc testnet", means: "a practice blockchain. Its USDC is play money with no value." },
  { word: "Server (operator)", means: "one of Arc's public computers that answers questions about the chain." },
  { word: "Hash", means: "a payment's fingerprint. Anyone can look it up." },
  { word: "Gas", means: "the small fee the network charges to carry a payment." },
  { word: "Circle", means: "the company behind USDC. Its wallets service can hold keys and sign for us." },
];

export const PARTS: readonly Part[] = [
  /* ── what you see: the desk ───────────────────────── */
  {
    id: "desk",
    layer: "screen",
    name: "Desk page",
    does: "The main screen. You press send, and it shows each step as the server reports it. It never shows a step the server has not confirmed.",
    files: ["src/desk/Desk.tsx"],
    fns: [
      { name: "Desk", does: "Lays out the page and keeps track of what is on it." },
      { name: "load", does: "Asks the server for balances, limits and which servers are up." },
      { name: "run", does: "Starts a payment or a sweep and listens to its steps live." },
      {
        name: "follow",
        does: "If the connection drops or the page reloads, picks the same payment back up.",
      },
      { name: "verify", does: "Asks the server to prove any payment, given its hash." },
      { name: "WalletEnd", does: "Shows a wallet's balance and address at each end of the track." },
    ],
    calls: ["rail", "proofview", "stages", "codemapview", "bits", "api"],
    stages: ["notice"],
  },
  {
    id: "rail",
    layer: "screen",
    name: "Track picture",
    does: "Draws the payment's journey as eight stations on a track. A station lights up only after the server says that step passed.",
    files: ["src/desk/Rail.tsx"],
    fns: [{ name: "Rail", does: "Draws the lanes, the track, the stations and the moving amount." }],
    calls: ["stages", "bits"],
    stages: [],
  },
  {
    id: "proofview",
    layer: "screen",
    name: "Proof tiles",
    does: "Shows each proof check as its own tile, which servers agree, and a button to download the evidence.",
    files: ["src/desk/Proof.tsx"],
    fns: [{ name: "Proof", does: "Draws the verdict, one tile per check, and the servers that agree." }],
    calls: ["stages", "bits"],
    stages: ["proof"],
  },
  {
    id: "codemapview",
    layer: "screen",
    name: "This code map",
    does: "The map you are reading. It lights up the parts of the code busy in the step shown on the track, and can show the exact lines of each function.",
    files: ["src/desk/CodeMap.tsx", "src/desk/Source.tsx", "src/desk/parts.ts"],
    fns: [
      {
        name: "CodeMap",
        file: "src/desk/CodeMap.tsx",
        does: "Draws the layers, the parts and the card for the part you pick.",
      },
      {
        name: "PartSource",
        file: "src/desk/Source.tsx",
        does: "Lists each function with its file and line, and shows the code when you tap it.",
      },
      {
        name: "locate",
        file: "src/desk/parts.ts",
        does: "Finds the line where a function starts and the line where it ends.",
      },
      {
        name: "partsFor",
        file: "src/desk/parts.ts",
        does: "Lists the parts that work in one step.",
      },
    ],
    calls: ["stages", "bits"],
    stages: [],
    pure: true,
  },
  {
    id: "stages",
    layer: "screen",
    name: "Step tracker for the screen",
    does: "Turns the server's list of steps into one state per station: waiting, working, passed or stopped.",
    files: ["src/desk/stages.ts"],
    fns: [
      { name: "stageStates", does: "Works out each station's state from the steps so far." },
      { name: "focusStage", does: "Picks the station you should be looking at." },
      { name: "lastSaid", does: "Finds the server's latest message for a station." },
      { name: "readNdjson", does: "Reads the server's live updates one line at a time." },
      { name: "short", does: "Shortens a long hash so it fits on screen." },
    ],
    calls: [],
    stages: [],
    pure: true,
  },
  {
    id: "bits",
    layer: "screen",
    name: "Small shared pieces",
    does: "Things every screen uses: the copy button, a style helper, the error page and the colours.",
    files: [
      "src/desk/bits.tsx",
      "src/lib/utils.ts",
      "src/lib/error-component.tsx",
      "src/styles.css",
    ],
    fns: [
      { name: "Copy", file: "src/desk/bits.tsx", does: "Copies a value and says \"copied\" in place." },
      { name: "cn", file: "src/lib/utils.ts", does: "Combines style names." },
      {
        name: "AppErrorComponent",
        file: "src/lib/error-component.tsx",
        does: "The page shown if the screen itself breaks.",
      },
    ],
    calls: [],
    stages: [],
  },

  /* ── web addresses ──────────────────────────────────── */
  {
    id: "routes",
    layer: "routes",
    name: "Web addresses",
    does: "Decides which web address shows which page, and which addresses go to the server instead. Also sets the page title, fonts and colours.",
    files: [
      "src/routes/index.tsx",
      "src/routes/__root.tsx",
      "src/routes/api/$.ts",
      "src/router.tsx",
      "src/routeTree.gen.ts",
    ],
    fns: [
      {
        name: "Route",
        file: "src/routes/index.tsx",
        does: "Sends the home address to the desk page.",
      },
      {
        name: "handle",
        file: "src/routes/api/$.ts",
        does: "Hands every /api request to the desk's front door.",
      },
      {
        name: "getRouter",
        file: "src/router.tsx",
        does: "Builds the list of addresses from the generated route table.",
      },
    ],
    calls: ["desk", "api", "bits", "pocapp", "pocapi"],
    stages: [],
  },

  /* ── what you see: the merchant app ─────────────────── */
  {
    id: "pocapp",
    layer: "screen",
    name: "Merchant app",
    does: "Accounting software for a shop that gets paid in test USDC, a bit like Xero. It covers invoices, bills, matching payments, accounts, reports, archived books and a page where customers pay. The screen only asks the server; it can never sign a payment.",
    files: [
      "src/app/ui.tsx",
      "src/app/client.ts",
      "src/app/format.ts",
      "src/app/Confirm.tsx",
      "src/app/DocForm.tsx",
      "src/routes/app.tsx",
      "src/routes/app.index.tsx",
      "src/routes/app.sales.tsx",
      "src/routes/app.purchases.tsx",
      "src/routes/app.reconcile.tsx",
      "src/routes/app.accounting.tsx",
      "src/routes/app.reports.tsx",
      "src/routes/app.archive.tsx",
      "src/routes/pay.$id.tsx",
      "src/app/MoveToCollection.tsx",
      "src/app/FreshBooks.tsx",
      "src/routes/app.compliance.tsx",
      "src/routes/legal.privacy.tsx",
      "src/app/LegalPage.tsx",
      "src/routes/legal.terms.tsx",
      "src/app/Disclosure.tsx",
      "src/app/InsightsCards.tsx",
      "src/app/TrackingSetup.tsx",
      "src/app/BudgetEditor.tsx",
      "src/app/DocApproval.tsx",
      "src/app/WhereMoneyIs.tsx",
      "src/app/RandPanel.tsx",
      "src/routes/app.contacts.tsx",
      "src/routes/app.settings.tsx",
    ],
    fns: [
      {
        name: "BooksProvider",
        does: "Loads the books, keeps them fresh and runs each thing you ask for.",
      },
      { name: "api", file: "src/app/client.ts", does: "Sends one request to the merchant server." },
      { name: "DocForm", file: "src/app/DocForm.tsx", does: "The form for the lines of an invoice or bill." },
      { name: "Shell", file: "src/routes/app.tsx", does: "The app's top bar and page frame." },
      { name: "Sales", file: "src/routes/app.sales.tsx", does: "Quotes, invoices and payment links." },
      { name: "Contacts", file: "src/routes/app.contacts.tsx", does: "Lists customers and suppliers with what each owes or is owed, and adds, edits, archives or restores them." },
      { name: "Settings", file: "src/routes/app.settings.tsx", does: "Shows the organisation, fee, wallets and screening status, and sets the batch interval and settlement currency." },
      { name: "Pay", file: "src/routes/pay.$id.tsx", does: "The page where a customer pays an invoice." },
      {
        name: "MoveToCollection",
        file: "src/app/MoveToCollection.tsx",
        does: "Moves the shop's own money from its spending wallet to its collection wallet, once per request.",
      },
    ],
    calls: ["pocbooks", "pocapi", "paycaps", "policy", "treasurypanel", "pocscreens", "pocxero", "tracker", "controls", "pocinsights", "fiat"],
    stages: [],
  },
  {
    id: "tracker",
    layer: "screen",
    name: "Payment tracker",
    does: "Shows every payment in one row, with where it is in the process: asked for, approved, paid, matched, fee taken, paid out, settled. It also flags anything stuck, held or refunded. It only reads the books; it never changes them.",
    files: ["src/app/LivePayments.tsx", "src/lib/poc/pipeline.ts", "src/lib/poc/pipeline.test.ts"],
    fns: [
      {
        name: "paymentPipeline",
        file: "src/lib/poc/pipeline.ts",
        does: "Builds the rows: every payment request, every payment that came in without one, and every bill payment. Every transfer the books have seen lands in some row.",
      },
      {
        name: "LivePayments",
        file: "src/app/LivePayments.tsx",
        does: "Draws the rows with each step ticked off and a link to the transaction.",
      },
      {
        name: "usePipeline",
        file: "src/app/LivePayments.tsx",
        does: "Refreshes every few seconds while you are looking, and slows down when you are not.",
      },
    ],
    calls: ["pocapp", "pocbooks", "fiat"],
    stages: [],
  },
  {
    id: "pocscreens",
    layer: "screen",
    name: "Merchant app: extra screens",
    does: "Find and fix wrongly coded lines, the list of products and services, and a printable invoice for customers.",
    files: ["src/app/Recode.tsx", "src/routes/i.$id.tsx", "src/routes/app.items.tsx"],
    fns: [
      {
        name: "Recode",
        file: "src/app/Recode.tsx",
        does: "Searches posted lines and moves the ticked ones to the right account, with a journal entry.",
      },
      { name: "Items", file: "src/routes/app.items.tsx", does: "Lists products and services and adds new ones." },
      {
        name: "OnlineInvoice",
        file: "src/routes/i.$id.tsx",
        does: "Shows one invoice's public details for printing, with a QR code to pay if payment is still open.",
      },
    ],
    calls: ["pocxero", "pocapp", "pocbooks"],
    stages: [],
  },
  {
    id: "treasurypanel",
    layer: "screen",
    name: "Treasury tab",
    does: "The Treasury tab on the Accounting page. It shows one balance across chains and lets you swap, move money between chains or deposit, using Circle's App Kit. If a flow is not available, it says so plainly and says why.",
    files: ["src/app/TreasuryPanel.tsx"],
    fns: [
      { name: "TreasuryPanel", does: "Shows each flow, a link to its docs, and buttons to estimate or run it." },
      { name: "go", does: "Asks the server for an estimate, or for a small, capped test run." },
    ],
    calls: ["pocapp", "pocbooks"],
    stages: [],
  },

  /* ── front doors ────────────────────────────────────── */
  {
    id: "api",
    layer: "api",
    name: "Desk front door",
    does: "The only way into the desk's server. It turns away requests from other websites, will not accept a destination (money can only go to our own wallets), checks every input, and sends each step back as it happens.",
    files: ["src/lib/arcrail/http.server.ts", "src/lib/arcrail/source.server.ts", "src/lib/arcrail/origin.ts", "src/lib/arcrail/origin.test.ts", "src/lib/arcrail/anynode.ts", "src/lib/arcrail/anynode.test.ts", "src/lib/arcrail/gatehealth.test.ts", "src/lib/arcrail/tunnelgate.ts", "src/lib/arcrail/tunnelgate.test.ts", "scripts/test-link.ts", "scripts/cloud-start.mjs", "scripts/fly-secrets.mjs", "scripts/render-deploy.mjs", "scripts/render-redeploy.mjs", "scripts/demo-wallet.mjs", "scripts/railway-live.mjs"],
    fns: [
      {
        name: "handleArcApi",
        does: "Sends each request to the right place: status, server health, send, sweep, verify and evidence.",
      },
      {
        name: "sameOrigin",
        does: "Turns away a request that did not come from the desk's own page.",
        file: "src/lib/arcrail/origin.ts",
      },
      { name: "readBody", does: "Reads a request, but no more than 8 KB of it." },
      { name: "str", does: "Keeps a field only if it is a short piece of text." },
      { name: "stream", does: "Sends one line per step, then the result." },
      { name: "sampleHash", does: "Finds a recent public payment for you to try the proof on." },
      {
        name: "quoteSource",
        file: "src/lib/arcrail/source.server.ts",
        does: "Shows the exact code lines on this map. It can only open files that are on the map.",
      },
    ],
    calls: ["engine", "policy", "network", "codemapview", "keystore"],
    stages: ["notice"],
  },
  {
    id: "pocapi",
    layer: "api",
    name: "Merchant front door",
    does: "The merchant app's server. It checks each request, updates the books saved on disk, and pays bills only through the desk's payment engine, never on its own. It also keeps old books in an archive you can still read. The books live in a cloud database (Neon Postgres) with a daily backup, each business's books kept apart from the others. Other software can connect through a numbered API with its own keys, and gets signed messages (webhooks) when something happens, sent only to public addresses.",
    files: [
      "src/lib/poc/api.server.ts",
      "src/lib/poc/store.server.ts",
      "src/lib/poc/storecore.ts",
      "src/lib/poc/storefile.server.ts",
      "src/lib/poc/storepg.server.ts",
      "src/lib/poc/storecore.test.ts",
      "src/lib/db/db.server.ts",
      "src/lib/db/shared.test.ts",
      "src/lib/db/signerhome.server.ts",
      "src/lib/db/signerhome.test.ts",
      "src/lib/db/journal.db.server.ts",
      "src/lib/db/testdb.ts",
      "src/lib/db/merchants.server.ts",
      "src/lib/db/isolation.test.ts",
      "src/lib/db/backup.server.ts",
      "src/lib/db/backup.test.ts",
      "scripts/db-backup.ts",
      "scripts/db-restore.ts",
      "scripts/neon-env.mjs",
      "src/lib/db/apikeys.server.ts",
      "src/lib/db/idempotency.server.ts",
      "src/lib/poc/v1.ts",
      "src/lib/poc/v1.server.ts",
      "src/lib/poc/v1.live.server.ts",
      "src/lib/poc/v1.test.ts",
      "src/routes/api/v1/$.ts",
      "src/lib/poc/webhooks.ts",
      "src/lib/poc/webhooks.test.ts",
      "src/lib/poc/pinnedfetch.server.ts",
      "src/lib/poc/pinnedfetch.test.ts",
      "src/lib/db/webhooks.server.ts",
      "scripts/api-key.ts",
      "scripts/db-import.ts",
      "scripts/db-migrate.ts",
      "src/lib/poc/archive.server.ts",
      "src/lib/poc/archive.test.ts",
      "src/lib/poc/chain.server.ts",
      "src/lib/poc/chainproof.server.ts",
      "src/routes/api/poc/$.ts",
      "src/lib/poc/guard.ts",
      "src/lib/poc/apiguard.ts",
      "src/lib/poc/guard.test.ts",
      "src/lib/poc/apiguard.test.ts",
      "src/lib/poc/chain.server.test.ts",
      "src/lib/poc/store.test.ts",
      "src/lib/poc/intentid.test.ts",
      "src/lib/poc/closeready.test.ts",
    ],
    fns: [
      { name: "handlePocApi", does: "Sends every /api/poc request to the right place." },
      { name: "handleV1", file: "src/lib/poc/v1.server.ts", does: "Answers other software that connects with an API key: invoices, payments and payouts, one business at a time." },
      { name: "authenticate", file: "src/lib/db/apikeys.server.ts", does: "Checks an API key. Only a scrambled copy of each key is stored, so a leaked database gives no keys away." },
      { name: "deliverDue", file: "src/lib/db/webhooks.server.ts", does: "Sends waiting webhook messages, each signed so the receiver can tell it came from us, and retries later ones that failed." },
      { name: "pinnedFetch", file: "src/lib/poc/pinnedfetch.server.ts", does: "Looks up a webhook address once, refuses private ones, and connects to exactly that address so it cannot be swapped mid-send." },
      { name: "startDailyBackup", file: "src/lib/db/backup.server.ts", does: "Takes a copy of the whole database once a day and keeps the last 30." },
      { name: "load", file: "src/lib/poc/store.server.ts", does: "Gives the books from memory, loaded from Postgres (Neon) or the JSON file." },
      {
        name: "mutate",
        file: "src/lib/poc/store.server.ts",
        does: "Changes the books and saves them in one go, so a half-change is never saved.",
      },
      {
        name: "syncWallet",
        file: "src/lib/poc/chain.server.ts",
        does: "Fetches new payments from the blockchain into the books.",
      },
    ],
    calls: ["pocbooks", "engine", "journal", "policy", "keystore", "network", "api", "compliance", "kits", "paycaps", "pocxero", "tracker", "controls", "pocinsights", "circle", "fiat"],
    stages: [],
    network: true,
  },

  /* ── money movers and books ─────────────────────────── */
  {
    id: "engine",
    layer: "engine",
    name: "Payment engine",
    does: "Moves money, one payment at a time, through eight steps in order, and stops at the first step that fails. Once a payment is signed it never signs it again: it re-sends the same payment until it is proven or clearly dropped.",
    files: ["src/lib/arcrail/treasury.server.ts", "src/lib/arcrail/resume.ts", "src/lib/arcrail/sendlock.ts"],
    fns: [
      { name: "sendTestnet", does: "Puts a payment in the queue, so two clicks can never race each other." },
      {
        name: "sendTestnetMemo",
        does: "The same eight steps, but the payment carries a reference (like an invoice number) through Arc's Memo contract.",
      },
      {
        name: "run",
        does: "Steps 1 to 6: notice, rules, network, balance, dry run, sign. On Circle wallets the fee is Circle's own \"low\" fee, read just before the dry run.",
      },
      { name: "settle", does: "Steps 6 to 8: send it out, find which block it landed in, prove it. Records the fee actually paid." },
      { name: "broadcast", does: "Sends the same signed payment to all four servers at once." },
      { name: "signWithCircle", does: "Circle wallets: writes the request down first, then asks Circle to sign and send it, and follows it until there is a hash." },
      { name: "seal", does: "Writes a record into the sealed journal, or refuses to go on if it cannot." },
      { name: "syncFromDisk", does: "Re-reads the journal from disk before every decision. The copy in memory is never trusted." },
      { name: "signLocal", does: "Local keys: signs a payment whose details were written down first." },
      {
        name: "resumePlan",
        file: "src/lib/arcrail/resume.ts",
        does: "Decides what a retry of a known payment may do. It never allows a new signature.",
      },
      {
        name: "acquireSendLock",
        file: "src/lib/arcrail/sendlock.ts",
        does: "Makes sure only one payment is being sent at a time, even with several copies of the desk running.",
      },
      { name: "hourSpent", does: "Adds up the last hour's spending, including payments still on their way." },
      {
        name: "recover",
        does: "On start-up, finishes any payment a previous run signed but did not complete.",
      },
      { name: "verifyHash", does: "Proves any payment by its hash, ours or anyone's." },
      { name: "treasuryStatus", does: "Balances, limits, journal health and recent payments." },
      { name: "sweepReceiver", does: "Sends the receiving wallet's money back to the desk." },
    ],
    calls: ["policy", "keystore", "journal", "proofserver", "proof", "network", "memo", "chaincap", "circle", "pocapi"],
    stages: ["notice", "policy", "chain", "balance", "simulate", "sign", "block", "proof"],
  },
  {
    id: "pocbooks",
    layer: "engine",
    name: "Merchant books and settlement",
    does: "The shop's accounts, kept exactly (no rounding), where every entry balances. It holds invoices and bills, payment requests, matching of payments, closing a period, reports, and settlement: once a customer's payment is matched, the fee is booked and the rest is queued to be paid on to the merchant.",
    files: [
      "src/lib/poc/books.ts",
      "src/lib/poc/money.ts",
      "src/lib/poc/reports.ts",
      "src/lib/poc/settlement.test.ts",
      "src/lib/poc/refunds.test.ts",
      "src/lib/poc/money.test.ts",
      "src/lib/poc/backfill.test.ts",
      "src/lib/poc/audit.test.ts",
      "src/lib/poc/audit-live.test.ts",
      "src/lib/poc/settlerules.test.ts",
      "src/lib/poc/settlerules.ts",
      "src/lib/poc/contacts.ts",
      "src/lib/poc/contacts.test.ts",
    ],
    fns: [
      { name: "post", does: "Records an accounting entry, or refuses one that does not balance." },
      { name: "reconcile", does: "Matches a payment that came in to the request it pays." },
      { name: "resolveException", does: "Completes a payment that needed a person to decide." },
      {
        name: "feeSplit",
        does: "Splits a payment into the fee and the merchant's share. The share is rounded down to 6 decimal places and the fee takes the rest.",
      },
      {
        name: "beginSettlement",
        does: "Marks a queued payout as being sent, with the payment engine request it will use.",
      },
      {
        name: "recordSettlement",
        does: "Marks a payout as settled with its transaction hash, and books the money moving to the merchant.",
      },
      { name: "runClose", does: "Closes a period, checking the books against the real balance on the blockchain." },
      { name: "usdc", file: "src/lib/poc/money.ts", does: "Turns typed text into an exact amount." },
      { name: "profitLoss", file: "src/lib/poc/reports.ts", does: "Builds the profit and loss report." },
      { name: "contactBook", file: "src/lib/poc/contacts.ts", does: "Lists each contact with what they owe or are owed, from the same ledger as the aged reports." },
      { name: "removeContact", file: "src/lib/poc/contacts.ts", does: "Deletes a contact nothing names, and archives one that documents or bank rules still name." },
    ],
    calls: ["pocxero", "fiat", "policy"],
    stages: [],
    pure: true,
  },
  {
    id: "pocxero",
    layer: "engine",
    name: "Merchant app: bookkeeping extras",
    does: "Bank rules, find and fix, repeating invoices, the public invoice and products and services. Each one only works on the books and has no other effects.",
    files: ["src/lib/poc/xero.ts"],
    fns: [
      {
        name: "xeroAction",
        does: "Runs the requests this part owns, or says the request belongs elsewhere.",
      },
    ],
    calls: ["pocbooks"],
    stages: [],
    pure: true,
  },

  /* ── safety rules ───────────────────────────────────── */
  {
    id: "policy",
    layer: "guards",
    name: "Rules",
    does: "The desk's rules, checked before anything is signed. Test network only. Only between our own wallets. No extra instructions attached to a payment, with one approved exception (see Memo exception). Under the per-payment and hourly limits. Sanctions list clear. It also sets the fee limits.",
    files: ["src/lib/arcrail/policy.ts"],
    fns: [
      { name: "reviewTransfer", does: "Says yes, or gives the exact reason for no." },
      { name: "parseUsdc", does: "Turns typed text into an exact amount, and refuses anything odd." },
      { name: "formatUsdc", does: "Turns an exact amount back into text." },
      { name: "sweepAmount", does: "Works out how much can be swept while still leaving enough for the fee." },
      {
        name: "localMaxFee",
        does: "Local keys: the most we will pay per unit of gas. Twice the network's base fee, between 20 and 20,000 gwei.",
      },
      {
        name: "paidPerGas",
        does: "What a payment really costs per unit of gas: the base fee plus the tip, but never more than the maximum.",
      },
    ],
    calls: [],
    stages: ["policy", "balance"],
    pure: true,
  },
  {
    id: "paycaps",
    layer: "guards",
    name: "Pay-page limits",
    does: "Splits a payment over 1 USDC into smaller tagged parts that all match the same request. If the engine refuses a payment, it turns the refusal into a plain message. It decides nothing: the engine still checks every payment.",
    files: [
      "src/lib/poc/caps.ts",
      "src/lib/poc/caps.test.ts",
      "src/lib/poc/payview.ts",
      "src/lib/poc/payview.test.ts",
      "src/lib/poc/payouts.ts",
      "src/lib/poc/payouts.test.ts",
      "src/lib/poc/operating.test.ts",
      "src/lib/poc/split.test.ts",
      "src/lib/poc/rulepay.test.ts",
      "src/lib/poc/leftovers.test.ts",
      "src/lib/poc/transfer.test.ts",
      "src/lib/poc/payoutgas.test.ts",
      "src/lib/poc/batch.test.ts",
    ],
    fns: [
      {
        name: "intentView",
        does: "The only details the public pay page may see: one payment request, no contacts, no other invoices.",
        file: "src/lib/poc/payview.ts",
      },
      { name: "nextPart", does: "The next part to pay: at most 1 USDC, and the last part is exactly what is left." },
      { name: "planParts", does: "Every part, from nothing paid to fully paid." },
      { name: "roomFreesAt", does: "When the hourly limit frees up again. Gives no time if it cannot be sure." },
      { name: "capMessage", does: "Reads the refusal and says which limit stopped the payment." },
    ],
    calls: ["policy", "api", "pocbooks", "journal", "tracker", "fiat"],
    stages: ["policy", "balance", "simulate"],
    pure: true,
  },
  {
    id: "fiat",
    layer: "guards",
    name: "Rand rails (SIMULATION)",
    does: "One interface for rand: customer payments by instant EFT, card or bank transfer with a reference, and T+1 payouts to the merchant's bank. Only a simulator implements it today, so no real rand moves; a payment partner can replace it.",
    files: ["src/lib/poc/fiat/provider.ts", "src/lib/poc/fiat/simulator.ts", "src/lib/poc/fiat/calendar.ts", "src/lib/poc/fiat/fx.ts", "src/lib/poc/fiat/fiat.test.ts", "src/lib/poc/fiatbooks.test.ts", "src/lib/poc/fiatbooks.ts"],
    fns: [
      { name: "createSimulator", does: "The simulated rand provider: instant EFT and card paid at once, bank transfers matched by reference, payouts released on their value date.", file: "src/lib/poc/fiat/simulator.ts" },
      { name: "nextBusinessDay", does: "T+1: skips weekends and South African public holidays.", file: "src/lib/poc/fiat/calendar.ts" },
      { name: "zarCentsToUsdc", does: "Rand cents to USDC at the labelled demo rate, exact in bigint.", file: "src/lib/poc/fiat/fx.ts" },
    ],
    calls: ["pocbooks", "tracker"],
    stages: ["policy"],
    pure: true,
  },
  {
    id: "keystore",
    layer: "guards",
    name: "Key vault",
    does: "The only code that touches the desk's own private keys. Its signer has no setting for destination, network or extra instructions, so it can only sign a capped payment between the desk's own two wallets. When Circle wallets are switched on, Circle holds the keys and this vault signs nothing.",
    files: ["src/lib/arcrail/keystore.server.ts", ".env.example"],
    secrets: [".env"],
    fns: [
      {
        name: "loadDotEnv",
        does: "Reads the settings file (.env) at start-up, however the server is started.",
      },
      { name: "signTransfer", does: "Signs one payment, re-checking the limit and gas itself." },
      { name: "signMemoPayment", does: "Signs the one approved Memo payment, building and checking it itself." },
      { name: "addresses", does: "Gives out the two wallet addresses, never the keys." },
      {
        name: "load",
        does: "Reads the keys from .env, or from a generated key file if .env has none.",
      },
      { name: "wrap", does: "Locks the key file with a passphrase, if one is set." },
      { name: "unwrap", does: "Unlocks it, or refuses to sign if the passphrase is wrong." },
    ],
    calls: ["policy", "network", "memo", "circle"],
    stages: ["policy", "sign"],
    key: "signs",
  },
  {
    id: "chaincap",
    layer: "guards",
    name: "Hourly limit, from the blockchain",
    does: "Counts this hour's spending from the blockchain itself, not from our own notes, so a second copy of the desk can never get its own extra 5 USDC an hour. If the blockchain cannot be read, nothing is sent.",
    files: ["src/lib/arcrail/chaincap.ts", "src/lib/arcrail/chaincap.server.ts"],
    fns: [
      {
        name: "sumOutflows",
        file: "src/lib/arcrail/chaincap.ts",
        does: "Adds up what left either desk wallet in the last hour.",
      },
      {
        name: "readChainSpend",
        file: "src/lib/arcrail/chaincap.server.ts",
        does: "Reads every block of the last hour in chunks the servers allow, or fails.",
      },
      {
        name: "chainSpentThisHour",
        file: "src/lib/arcrail/chaincap.server.ts",
        does: "The figure the rules use, remembered for at most 3 seconds.",
      },
    ],
    calls: ["network"],
    stages: ["policy"],
    network: true,
  },
  {
    id: "memo",
    layer: "guards",
    name: "Memo exception",
    does: "The desk's one approved exception to \"no extra instructions\": a USDC payment to the desk's own wallet sent through Arc's Memo contract, so the payment and its reference arrive together. Any other contract, action or recipient is still refused.",
    files: ["src/lib/arcrail/memo.ts"],
    fns: [
      {
        name: "reviewMemoCall",
        does: "Checks the payment's actual bytes: the Memo contract only, nothing sent directly, one USDC payment to our wallet, within the limits.",
      },
      { name: "encodeMemoPayment", does: "Builds the one allowed Memo payment." },
      { name: "memoIdFrom", does: "Turns an invoice or request number into the reference the books read back." },
      { name: "checkMemoReceipt", does: "Finds the money arriving, and the reference, in the payment's receipt." },
    ],
    calls: ["policy"],
    stages: ["policy", "sign", "proof"],
    pure: true,
  },
  {
    id: "journal",
    layer: "guards",
    name: "Sealed journal",
    does: "A record you can only add to. Each line carries a seal of the line before, so any edited, removed or reordered line is spotted, and then the desk refuses to sign anything.",
    files: ["src/lib/arcrail/journal.ts"],
    fns: [
      { name: "sealLine", does: "Seals a new line onto the end." },
      { name: "readChain", does: "Reads the journal back and finds the first broken seal." },
      {
        name: "resealAll",
        does: "Repairs a journal two writers forked. Keeps every entry, refuses an edited one, and redoes only the seals.",
      },
    ],
    calls: [],
    stages: ["policy", "sign", "proof"],
    pure: true,
  },
  {
    id: "compliance",
    layer: "guards",
    name: "Who we deal with",
    does: "Checks the people the shop pays and gets paid by against Circle's Compliance Engine, when it is set up. Otherwise the desk's own blocklist decides, and the result says which one was used.",
    files: [
      "src/lib/poc/compliance.server.ts",
      "src/lib/poc/compliance.server.test.ts",
      "src/lib/poc/screening.test.ts",
    ],
    fns: [
      {
        name: "createScreener",
        does: "Sets up the checker with its key, network, time limit and short-term memory.",
        file: "src/lib/poc/compliance.server.ts",
      },
      {
        name: "screen",
        does: "Checks one address, and falls back to the local blocklist if anything goes wrong.",
        file: "src/lib/poc/compliance.server.ts",
      },
      {
        name: "screeningStatus",
        does: "Says whether Circle screening is on and why, naming the settings but never their values.",
        file: "src/lib/poc/compliance.server.ts",
      },
    ],
    calls: ["pocbooks"],
    stages: [],
    network: true,
  },

  /* ── proof ──────────────────────────────────────────── */
  {
    id: "proofserver",
    layer: "proof",
    name: "Evidence collector",
    does: "Asks all four servers where the payment landed, then downloads that whole block from a server that agrees with most of the others.",
    files: ["src/lib/arcrail/proof.server.ts"],
    fns: [
      { name: "gatherEvidence", does: "Collects every server's answer and the raw block." },
      { name: "rawOf", does: "Rebuilds each payment's signed bytes from the block." },
    ],
    calls: ["network"],
    stages: ["block", "proof"],
    network: true,
  },
  {
    id: "proof",
    layer: "proof",
    name: "Proof checker",
    does: "Redoes the block's own maths from the raw data, so we do not have to take any server's word for it.",
    files: ["src/lib/arcrail/proof.ts"],
    fns: [
      { name: "verifyEvidence", does: "Runs every check and gives the verdict." },
      { name: "orderedTrieRoot", does: "Rebuilds the block's summary of its payments, or of their results." },
      { name: "encodeReceipt", does: "Writes a payment's result exactly as the blockchain stores it." },
      { name: "headerHash", does: "Works out the block's fingerprint from its header." },
    ],
    calls: ["memo"],
    stages: ["block", "proof"],
    pure: true,
  },

  /* ── outside connections ────────────────────────────── */
  {
    id: "network",
    layer: "network",
    name: "Arc servers",
    does: "Talks to Arc testnet's four public servers. Only test-network addresses are listed, and the file refuses to load if a real-money one is added. If one server is busy, the next is tried.",
    files: ["src/lib/arcrail/rpc.ts", "src/lib/arcrail/arc-chain.ts", "src/lib/arcrail/plainerror.ts"],
    fns: [
      {
        name: "failoverRequest",
        file: "src/lib/arcrail/rpc.ts",
        does: "Asks the first server that is not resting. A busy server rests for a while and the next one is asked.",
      },
      {
        name: "plainError",
        file: "src/lib/arcrail/plainerror.ts",
        does: "Turns any error into plain words. No server address or request contents reach a person.",
      },
      {
        name: "healthyRpc",
        file: "src/lib/arcrail/rpc.ts",
        does: "Uses the first server that answers and confirms it is the test network (5042002).",
      },
      {
        name: "clientFor",
        file: "src/lib/arcrail/rpc.ts",
        does: "One reusable connection per server.",
      },
      {
        name: "pulseWitnesses",
        file: "src/lib/arcrail/rpc.ts",
        does: "Checks all four servers' health for the top bar.",
      },
      {
        name: "arcTestnet",
        file: "src/lib/arcrail/arc-chain.ts",
        does: "Arc testnet's network number, currency and explorer.",
      },
    ],
    calls: [],
    stages: ["chain", "balance", "simulate", "sign", "block", "proof"],
    network: true,
  },
  {
    id: "circle",
    layer: "network",
    name: "Circle wallets",
    does: "Lets Circle hold the keys and sign instead of the desk. Circle signs and sends; the desk still does every check before and the proof after. The request is written down before Circle is called, so a retry can never pay twice. The fee is Circle's own \"low\" fee, and only on the test network with test USDC.",
    files: ["src/lib/arcrail/circle.ts", "src/lib/arcrail/circle.server.ts"],
    fns: [
      {
        name: "readCircleConfig",
        file: "src/lib/arcrail/circle.ts",
        does: "Switches Circle on only if all six settings are present and well formed. Anything in between refuses, and the message never repeats a secret.",
      },
      {
        name: "circleLowFee",
        file: "src/lib/arcrail/circle.ts",
        does: "Takes Circle's \"low\" fee exactly as quoted, test network and test USDC only. Refuses a fee that is missing, odd or above the desk's ceiling.",
      },
      {
        name: "transferRequest",
        file: "src/lib/arcrail/circle.ts",
        does: "Builds the exact request sent to Circle: amount, our other wallet, fee and a repeat-safe key.",
      },
      {
        name: "memoRequest",
        file: "src/lib/arcrail/circle.ts",
        does: "The same for a Memo payment with a reference.",
      },
      {
        name: "checkWallets",
        file: "src/lib/arcrail/circle.ts",
        does: "Before the first payment, checks with Circle that both wallets and the USDC token are the ones we expect.",
      },
      {
        name: "driveCircleTransfer",
        file: "src/lib/arcrail/circle.ts",
        does: "Asks Circle once, then follows the payment until it has a hash, fails for good, or runs out of time.",
      },
      {
        name: "circleErrorText",
        file: "src/lib/arcrail/circle.ts",
        does: "Turns Circle's errors into a fixed sentence: the status, the code and the names of rejected fields, never their values.",
      },
      {
        name: "circleApi",
        file: "src/lib/arcrail/circle.server.ts",
        does: "The real calls to Circle, through Circle's own software kit.",
      },
    ],
    calls: ["policy", "memo"],
    stages: ["simulate", "sign"],
    network: true,
  },
  {
    id: "kits",
    layer: "network",
    name: "Circle App Kit treasury",
    does: "Runs Circle's App Kit flows (swap, move between chains, deposit) on Arc testnet from a separate kit wallet, under the same per-payment and hourly limits. It always uses Circle's kit; it never builds these flows itself.",
    files: ["src/lib/poc/kits.ts", "src/lib/poc/kits.server.ts", "src/lib/poc/kits.test.ts"],
    fns: [
      {
        name: "kitAmount",
        does: "Turns a typed amount into the exact forms the limits and the kit each need.",
        file: "src/lib/poc/kits.ts",
      },
      {
        name: "parseKitRequest",
        does: "Accepts only known actions, token pairs and destination chains.",
        file: "src/lib/poc/kits.ts",
      },
      {
        name: "kitStatus",
        does: "Reads the one-balance-across-chains figure and says which flows are ready.",
        file: "src/lib/poc/kits.server.ts",
      },
      {
        name: "kitAction",
        does: "Estimates or runs one swap, cross-chain move or deposit.",
        file: "src/lib/poc/kits.server.ts",
      },
    ],
    calls: ["policy", "keystore", "pocbooks", "pocapi"],
    stages: [],
    network: true,
  },
  {
    id: "controls",
    layer: "guards",
    name: "Compliance controls",
    does: "Keeps each payment, payout, refund and transfer's evidence for five years, exports the audit file, answers data-subject requests, logs screening reviews and travel-rule details. Controls in place; legal review required.",
    files: [
      "src/lib/poc/compliance/state.ts",
      "src/lib/poc/compliance/records.ts",
      "src/lib/poc/compliance/records.test.ts",
      "src/lib/poc/compliance/actions.server.ts",
      "src/lib/poc/compliance/privacy.ts",
      "src/lib/poc/compliance/privacy.test.ts",
      "src/lib/poc/compliance/travel.ts",
      "src/lib/poc/compliance/travel.test.ts",
      "src/lib/poc/compliance/review.ts",
      "src/lib/poc/compliance/review.test.ts",
      "src/lib/poc/compliance/disclosures.ts",
      "src/lib/poc/compliance/disclosures.test.ts",
      "src/lib/poc/compliance/actions.test.ts",
    ],
    fns: [
      { name: "evidenceRecords", file: "src/lib/poc/compliance/records.ts", does: "Lists every money movement with its tx hash, timestamps, wallets, request id and keep-until date." },
      { name: "auditFile", file: "src/lib/poc/compliance/records.ts", does: "Builds the CSV or JSON audit file for a date range." },
      { name: "complianceAction", file: "src/lib/poc/compliance/actions.server.ts", does: "Runs the compliance actions posted to the merchant API." },
      { name: "minimalContact", file: "src/lib/poc/compliance/privacy.ts", does: "Keeps only a contact's name, kind, email and wallet, and refuses an ID number." },
      { name: "updateContact", file: "src/lib/poc/compliance/privacy.ts", does: "Changes a contact's name, email or wallet under the same rules, and never brings back an erased contact." },
      { name: "eraseContact", file: "src/lib/poc/compliance/privacy.ts", does: "Removes a person's details and keeps the ledger and transaction evidence." },
      { name: "travelRows", file: "src/lib/poc/compliance/travel.ts", does: "Shows the travel-rule details each outbound transfer would need; never blocks a send." },
      { name: "decideReview", file: "src/lib/poc/compliance/review.ts", does: "Records a person's release or reject of a screening hold, with the reason and who decided." },
      { name: "screeningLog", file: "src/lib/poc/compliance/review.ts", does: "Lists every automatic and human screening decision in time order." },
      { name: "feeDisclosure", file: "src/lib/poc/compliance/disclosures.ts", does: "Says who pays the fee and how much, before payment." },
      { name: "archiveBeforeReset", file: "src/lib/poc/compliance/actions.server.ts", does: "Writes the full audit file to disk before the demo books are reset." },
    ],
    calls: ["pocbooks", "policy", "pocxero", "keystore", "paycaps"],
    stages: [],
  },
  /* ── checks ─────────────────────────────────────────── */

  /* ── tests and tools ────────────────────────────────── */
  {
    id: "offline",
    layer: "checks",
    name: "Offline proof checker",
    does: "Re-checks a downloaded evidence file with no internet and no trust in this desk.",
    files: ["scripts/verify-evidence.ts"],
    fns: [],
    calls: ["proof"],
    stages: [],
    pure: true,
  },
  {
    id: "repair",
    layer: "checks",
    name: "Journal repair",
    does: "Repairs a journal that two writers forked (the 27 Nov 2026 incident). Keeps every entry and the original file beside it, holds the one-at-a-time lock, and refuses an edited line.",
    files: ["scripts/repair-journal.ts"],
    fns: [],
    calls: ["journal", "engine"],
    stages: [],
  },
  {
    id: "deploy",
    layer: "checks",
    name: "Public view-only copy",
    does: "Builds the public, view-only copy for Netlify. It copies the files on this map so they can be shown, never copies .env, and stops if a key value appears anywhere in the output.",
    files: ["scripts/netlify-build.ts"],
    fns: [],
    calls: ["codemapview"],
    stages: [],
  },
  {
    id: "pocinsights",
    layer: "engine",
    name: "Merchant app: insights and planning",
    does: "Xero's business snapshot, tracking, budgets, cash forecast, things to do and approvals, computed from the ledger as pure functions with an explicit date.",
    files: ["src/lib/poc/insights.ts", "src/lib/poc/insights.test.ts", "src/lib/poc/handbooks.ts", "src/lib/poc/tracking.ts", "src/lib/poc/tracking.test.ts", "src/lib/poc/budgets.ts", "src/lib/poc/budgets.test.ts", "src/lib/poc/cashflow.ts", "src/lib/poc/cashflow.test.ts", "src/lib/poc/actions.ts", "src/lib/poc/actions.test.ts", "src/lib/poc/approvals.ts", "src/lib/poc/approvals.test.ts", "src/lib/poc/moneymap.ts", "src/lib/poc/moneymap.test.ts", "src/lib/poc/chainproof.ts", "src/lib/poc/chainproof.test.ts"],
    fns: [
      { name: "insights", file: "src/lib/poc/insights.ts", does: "Cash in and out, profit trend, owed and overdue, top contacts and settlement totals for a period." },
      { name: "contactOf", file: "src/lib/poc/insights.ts", does: "Finds the customer or supplier behind a ledger line, following receipts and recodes." },
      { name: "handBooks", file: "src/lib/poc/handbooks.ts", does: "Hand-checked books the tests compare every figure against." },
      { name: "profitLossByTracking", file: "src/lib/poc/tracking.ts", does: "Splits the profit and loss into one column per tracking option, plus unassigned." },
      { name: "trackingAction", file: "src/lib/poc/tracking.ts", does: "Creates, renames and deletes tracking categories and options." },
      { name: "budgetVsActual", file: "src/lib/poc/budgets.ts", does: "Compares monthly budgets with the ledger, with the variance and its percentage." },
      { name: "cashForecast", file: "src/lib/poc/cashflow.ts", does: "Projects cash 30, 60 and 90 days out from open invoices, bills and queued payouts." },
      { name: "thingsToDo", file: "src/lib/poc/actions.ts", does: "Lists what needs doing, most urgent first, each linked to where it is done." },
      { name: "reminderDraft", file: "src/lib/poc/actions.ts", does: "Writes an overdue reminder for an invoice; nothing is sent." },
      { name: "approveDoc", file: "src/lib/poc/approvals.ts", does: "Approves an invoice or bill and records who approved it and when." },
      { name: "moneyMap", file: "src/lib/poc/moneymap.ts", does: "Splits every unit in the collection wallet into named parts with their Arc transactions, tied to the chain balance, as at any day." },
      { name: "blockAtOrBefore", file: "src/lib/poc/chainproof.ts", does: "Finds the last Arc block of a day, so a past day can be checked against the chain." },
      { name: "followMoney", file: "src/lib/poc/moneymap.ts", does: "Follows one invoice, bill or Arc transaction to where each part of its money is now." },
      { name: "docHistory", file: "src/lib/poc/approvals.ts", does: "Joins a document's logged steps and notes with its ledger events, oldest first." },
    ],
    calls: ["pocbooks", "pocxero"],
    stages: [],
    pure: true,
  },
  {
    id: "design",
    layer: "screen",
    name: "Design system",
    does: "ArcRail's tokens and components in light and dark, and a preview page at /app/design that shows them and three key screens with sample data. It reads nothing and sends nothing.",
    files: [
      "src/design/tokens.css",
      "src/design/tone.ts",
      "src/design/ui.tsx",
      "src/design/screens.tsx",
      "src/design/sample.ts",
      "src/design/Preview.tsx",
      "src/routes/app_.design.tsx",
    ],
    fns: [
      { name: "DesignPreview", file: "src/design/Preview.tsx", does: "Lays out the preview: foundations, components and three screens." },
      { name: "AppBar", file: "src/design/ui.tsx", does: "The top bar: brand, sections, the business and the network." },
      { name: "Amount", file: "src/design/ui.tsx", does: "Shows an amount exactly, with its reference digits and rand." },
      { name: "Stepper", file: "src/design/ui.tsx", does: "Draws a payment's steps only as the server reported them." },
      { name: "DataTable", file: "src/design/ui.tsx", does: "A table on wide screens, a card per row on phones." },
      { name: "ConfirmDialog", file: "src/design/ui.tsx", does: "Asks before anything that cannot be undone." },
      { name: "statusOf", file: "src/design/tone.ts", does: "Turns a status into words, a tone and an icon." },
      { name: "PayScreen", file: "src/design/screens.tsx", does: "The pay page in the new style, before and after paying." },
    ],
    calls: ["pocbooks", "paycaps"],
    stages: [],
  },
  {
    id: "tests",
    layer: "checks",
    name: "Desk tests",
    does: "Automatic checks that the rules, the journal, the proof (against a real Arc block), Circle wallets, the screen's step tracker, this map and its quoted lines all stay correct.",
    files: [
      "src/lib/arcrail/policy.test.ts",
      "src/lib/arcrail/journal.test.ts",
      "src/lib/arcrail/proof.test.ts",
      "src/lib/arcrail/proof.fixture.json",
      "src/desk/stages.test.ts",
      "src/desk/parts.test.ts",
      "src/desk/build.test.ts",
      "src/lib/arcrail/source.test.ts",
      "src/lib/arcrail/keystore.test.ts",
      "src/lib/poc/books.test.ts",
      "src/lib/arcrail/circle.test.ts",
      "src/lib/arcrail/memo.test.ts",
      "src/lib/arcrail/resume.test.ts",
      "src/lib/arcrail/repair.test.ts",
      "src/lib/arcrail/chaincap.test.ts",
      "src/lib/arcrail/failover.test.ts",
    ],
    fns: [],
    calls: [
      "policy",
      "journal",
      "proof",
      "stages",
      "codemapview",
      "api",
      "pocbooks",
      "keystore",
      "memo",
      "pocapi",
      "engine",
      "chaincap",
      "network",
      "circle",
    ],
    stages: [],
  },
  {
    id: "poctests",
    layer: "checks",
    name: "Merchant app tests",
    does: "Automatic checks for the merchant app's bookkeeping: report drill-downs and comparisons, bank rules, fixing coding, repeating invoices, the public invoice, and items.",
    files: [
      "src/lib/poc/reports.test.ts",
      "src/lib/poc/xero.test.ts",
      "src/lib/poc/audit.test.ts",
      "src/app/format.test.ts",
      "src/lib/poc/qty.test.ts",
    ],
    fns: [],
    calls: ["pocxero", "pocbooks", "pocapp"],
    stages: [],
  },
];

export function partsFor(stage: StageId | null): Set<string> {
  if (!stage) return new Set();
  return new Set(PARTS.filter((p) => p.stages.includes(stage)).map((p) => p.id));
}

/* ── exact lines ─────────────────────────────────────── */

/** Where the pushed copy of this code lives. Line links match it only when it is up to date. */
export const SOURCE_REPO =
  "https://github.com/MrsNqobiG/ArcRail/blob/desk/server-rail/desk-server/";

/** The file a function is defined in. */
export function fileOf(part: Part, fn: Fn): string {
  return fn.file ?? part.files[0]!;
}

export interface Span {
  /** 1-based line of the definition. */
  start: number;
  /** 1-based last line of its body. */
  end: number;
}

/**
 * Every line that defines `name` (a function, const or let), with where its body ends.
 * The end is found by balancing braces, brackets and parentheses from the definition line,
 * which is enough for this codebase's formatted TypeScript.
 */
export function locate(text: string, name: string): Span[] {
  const lines = text.split("\n");
  const esc = name.replace(/[$]/g, "\\$");
  const def = new RegExp(
    `^\\s*(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?(?:function\\s+|const\\s+|let\\s+)${esc}\\b`,
  );
  const spans: Span[] = [];
  lines.forEach((line, i) => {
    if (!def.test(line)) return;
    let depth = 0;
    let opened = false;
    for (let j = i; j < lines.length; j++) {
      for (const ch of lines[j]!) {
        if (ch === "{" || ch === "(" || ch === "[") {
          depth++;
          opened = true;
        } else if (ch === "}" || ch === ")" || ch === "]") depth--;
      }
      if ((opened && depth <= 0) || (!opened && /;\s*$/.test(lines[j]!))) {
        spans.push({ start: i + 1, end: j + 1 });
        return;
      }
    }
    spans.push({ start: i + 1, end: lines.length });
  });
  return spans;
}

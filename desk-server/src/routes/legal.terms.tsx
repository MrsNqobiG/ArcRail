import { createFileRoute } from "@tanstack/react-router";
import { LegalPage } from "@/app/LegalPage";
import { TERMS } from "@/lib/poc/compliance/disclosures";

export const Route = createFileRoute("/legal/terms")({
  head: () => ({ meta: [{ title: "Terms (draft for counsel) — ArcRail" }] }),
  component: Terms,
});

/** Draft terms of service, marked for counsel and not in force. */
function Terms() {
  return <LegalPage title="Terms of service (draft)" status={TERMS.status} sections={TERMS.sections} />;
}

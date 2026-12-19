import { createFileRoute } from "@tanstack/react-router";
import { LegalPage } from "@/app/LegalPage";
import { PRIVACY_NOTICE } from "@/lib/poc/compliance/privacy";

export const Route = createFileRoute("/legal/privacy")({
  head: () => ({ meta: [{ title: "Privacy notice (draft) — ArcRail" }] }),
  component: Privacy,
});

/** The POPIA s18 notice: what is collected, why, for how long, who sees it, and the data subject's rights. */
function Privacy() {
  return <LegalPage title="Privacy notice" status={PRIVACY_NOTICE.status} sections={PRIVACY_NOTICE.sections} />;
}

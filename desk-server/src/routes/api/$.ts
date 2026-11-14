import { createFileRoute } from "@tanstack/react-router";
import { handleArcApi } from "@/lib/arcrail/http.server";

const handle = ({ request }: { request: Request }) => handleArcApi(request);

export const Route = createFileRoute("/api/$")({
  server: {
    handlers: {
      GET: handle,
      POST: handle,
    },
  },
});

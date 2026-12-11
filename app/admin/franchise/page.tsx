import { redirect } from "next/navigation";
import { adminRoutes } from "@/lib/admin/routes";

/** The Franchise report is now part of the Overview. Old links and bookmarks land there. */
export default function FranchisePage() {
  redirect(adminRoutes.home());
}

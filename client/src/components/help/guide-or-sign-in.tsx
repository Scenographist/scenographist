import type { ReactNode } from "react";
import { Redirect } from "wouter";
import { articlesIn } from "@/lib/help-articles";

/** A Help address opened signed out. The exhibition articles are also public
 * guides, so those open there; for the rest the caller gives the sign-in form. */
export default function GuideOrSignIn({ article, children }: { article: string; children: ReactNode }) {
  return articlesIn("exhibition").some((entry) => entry.id === article) ? <Redirect to={`/guides/${article}`} replace /> : children;
}

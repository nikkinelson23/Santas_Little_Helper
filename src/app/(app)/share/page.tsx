import type { Metadata } from "next";
import { ShareCenter } from "./share-center";

export const metadata: Metadata = { title: "Favorite things forms" };

// Signed-in only: src/app/(app)/layout.tsx enforces auth.
export default function SharePage() {
  return <ShareCenter defaultFromName="" />;
}

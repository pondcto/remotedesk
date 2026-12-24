import type { Metadata } from "next";
import { SignInForm } from "@/components/sign-in";

export const metadata: Metadata = { title: "Sign in" };
export default function Page() {
  return <><h1 className="mb-5 text-lg font-semibold">Sign in</h1><SignInForm /></>;
}

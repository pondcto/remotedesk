"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PasswordField } from "@/components/sign-in";
import { Alert, Button, Field, useSubmit } from "@/components/ui";
import { api } from "@/lib/api";

export default function Page() {
  const router = useRouter();
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    // Nobody can mail out a new password later, so a typing mistake here would lock the account.
    if (d.get("password") !== d.get("again")) throw new Error("The two passwords don't match.");
    await api("POST", "/auth/signup", { name: d.get("name"), username: d.get("username"), password: d.get("password") });
    router.push("/dashboard");
  });
  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <title>Create an account - RemoteMorrow</title>
      <h1 className="text-lg font-semibold">Create your account</h1>
      <Field label="Your name" name="name" autoComplete="name" required maxLength={80} hint="Shown to people whose computers you connect to." />
      <Field label="Username" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required minLength={3} maxLength={32} pattern="[A-Za-z0-9][A-Za-z0-9._\-]{2,31}" title="3 to 32 letters, numbers, dots, dashes or underscores" hint="You sign in with this, and others use it to share computers with you." />
      <PasswordField autoComplete="new-password" hint="At least 10 characters. A few random words work well." />
      <PasswordField label="Repeat password" name="again" autoComplete="new-password" />
      {error && <Alert>{error}</Alert>}
      <Button type="submit" variant="blue" className="w-full" busy={busy}>Create account</Button>
      <p className="text-center text-xs text-dim">Already have one? <Link href="/login" className="text-blue-300 hover:underline">Sign in</Link></p>
    </form>
  );
}

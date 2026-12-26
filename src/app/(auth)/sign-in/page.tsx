import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { AuthForm } from "@/components/auth/auth-form";
import { AuthFormSkeleton } from "@/components/auth/auth-form-skeleton";
import { getCurrentUser } from "@/lib/session";
import { isGoogleConfigured } from "@/lib/env";
import { isAppleConfigured, isEmailLinkConfigured } from "@/lib/auth";
import { PRODUCT_NAME } from "@/lib/brand/names";

export const metadata: Metadata = {
  title: "Sign in",
  description: `Sign in to ${PRODUCT_NAME}: the best AI models in one calm workspace.`,
};

export default async function SignInPage() {
  if (await getCurrentUser()) redirect("/chat");

  const providers = {
    googleEnabled: isGoogleConfigured(),
    appleEnabled: isAppleConfigured(),
    emailLinkEnabled: isEmailLinkConfigured(),
  };

  return (
    <div className="space-y-6">
      <nav aria-label="Account access" className="alv-auth-switch">
        <Link href="/sign-in" aria-current="page">Sign in</Link>
        <Link href="/sign-up">Create account</Link>
      </nav>
      <div className="space-y-2">
        <h1 className="text-balance font-serif text-display font-medium tracking-tight">Welcome back</h1>
        <p className="text-body text-muted-foreground">{`Sign in to continue to ${PRODUCT_NAME}.`}</p>
      </div>
      {/* Provider-aware skeleton matching AuthForm geometry to prevent layout shift. */}
      <Suspense fallback={<AuthFormSkeleton mode="signin" {...providers} />}>
        <AuthForm
          mode="signin"
          googleEnabled={isGoogleConfigured()}
          appleEnabled={isAppleConfigured()}
          emailLinkEnabled={isEmailLinkConfigured()}
        />
      </Suspense>
    </div>
  );
}

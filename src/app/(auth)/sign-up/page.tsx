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
  title: "Create account",
  description: `Create your ${PRODUCT_NAME} account and start chatting with the best AI models in seconds.`,
};

export default async function SignUpPage() {
  if (await getCurrentUser()) redirect("/chat");

  const providers = {
    googleEnabled: isGoogleConfigured(),
    appleEnabled: isAppleConfigured(),
    emailLinkEnabled: isEmailLinkConfigured(),
  };

  return (
    <div className="space-y-6">
      <nav aria-label="Account access" className="alv-auth-switch">
        <Link href="/sign-in">Sign in</Link>
        <Link href="/sign-up" aria-current="page">Create account</Link>
      </nav>
      <div className="space-y-2">
        <h1 className="text-balance font-serif text-display font-medium tracking-tight">Create your account</h1>
        <p className="text-body text-muted-foreground">{`Start chatting with ${PRODUCT_NAME} in seconds.`}</p>
      </div>
      {/* Provider-aware skeleton matching AuthForm geometry to prevent layout shift. */}
      <Suspense fallback={<AuthFormSkeleton mode="signup" {...providers} />}>
        <AuthForm
          mode="signup"
          googleEnabled={isGoogleConfigured()}
          appleEnabled={isAppleConfigured()}
          emailLinkEnabled={isEmailLinkConfigured()}
        />
      </Suspense>
    </div>
  );
}

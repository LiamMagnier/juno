import Link from "next/link";
import { PublicThemeToggle } from "@/components/public/theme-toggle";
import { PublicBrand, PublicFrame } from "@/components/public/public-frame";
import { Construction } from "@/components/home/construction";
import { AuthShowcase } from "@/components/auth/auth-showcase";

/**
 * Access: a luminous obsidian/indigo interactive showcase canvas beside the
 * clean connection form. Phones collapse the showcase panel so the inputs
 * sit immediately above the fold.
 */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <PublicFrame className="alevr-auth alv">
      <div className="alv-access">
        <aside className="alv-access-panel alv-deep">
          <div className="alv-access-brand">
            <PublicBrand height={26} tone="current" />
          </div>
          <div className="alv-access-construction" aria-hidden="true">
            <Construction parallax lamp />
          </div>
          <div className="alv-access-showcase-slot">
            <AuthShowcase />
          </div>
        </aside>
        <div className="alv-access-main">
          <header className="alv-access-head">
            <PublicBrand height={24} className="alv-access-phone-brand" />
            <div className="flex items-center gap-4">
              <Link
                href="/"
                className="inline-flex min-h-11 items-center rounded-lg px-2 text-ui text-muted-foreground transition-colors duration-fast ease-out-soft hover:text-foreground"
              >
                Back to home
              </Link>
              <PublicThemeToggle />
            </div>
          </header>
          <main className="alevr-auth-form">{children}</main>
          <footer className="alv-access-foot text-caption leading-relaxed text-muted-foreground">
            <p className="max-w-sm">
              By continuing you accept the{" "}
              <Link href="/legal/cgu" lang="fr" className="underline underline-offset-4 hover:text-foreground">
                terms of service
              </Link>{" "}
              and the{" "}
              <Link href="/legal/confidentialite" lang="fr" className="underline underline-offset-4 hover:text-foreground">
                privacy policy
              </Link>
              .
            </p>
            <nav aria-label="Legal" className="flex flex-wrap gap-x-6">
              <Link href="/legal/confidentialite" lang="fr" className="inline-flex min-h-11 items-center hover:text-foreground">
                Privacy
              </Link>
              <Link href="/legal/cgu" lang="fr" className="inline-flex min-h-11 items-center hover:text-foreground">
                Terms
              </Link>
              <Link href="/legal/mentions-legales" lang="fr" className="inline-flex min-h-11 items-center hover:text-foreground">
                Legal notice
              </Link>
            </nav>
          </footer>
        </div>
      </div>
    </PublicFrame>
  );
}

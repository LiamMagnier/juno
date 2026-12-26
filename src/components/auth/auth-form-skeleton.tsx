/** A provider-aware placeholder matching AuthForm geometry to prevent layout shift. */
export function AuthFormSkeleton({
  mode,
  googleEnabled = false,
  appleEnabled = false,
  emailLinkEnabled = false,
}: {
  mode: "signin" | "signup";
  googleEnabled?: boolean;
  appleEnabled?: boolean;
  emailLinkEnabled?: boolean;
}) {
  const oauthCount = Number(googleEnabled) + Number(appleEnabled);
  return (
    <div className="space-y-5" role="status" aria-label="Loading the form">
      {oauthCount > 0 && (
        <div className="space-y-2.5" aria-hidden="true">
          {googleEnabled && <div className="skeleton h-12 w-full rounded-control" />}
          {appleEnabled && <div className="skeleton h-12 w-full rounded-control" />}
        </div>
      )}
      {oauthCount > 0 && (
        <div className="flex h-5 items-center gap-3" aria-hidden="true">
          <span className="h-px flex-1 bg-border/60" />
          <span className="skeleton h-3 w-6 rounded-micro" />
          <span className="h-px flex-1 bg-border/60" />
        </div>
      )}
      <div className="space-y-4" aria-hidden="true">
        {(mode === "signup" ? [0, 1, 2] : [0, 1]).map((i) => (
          <div key={i} className="space-y-2">
            <div className="skeleton h-4 w-16 rounded-micro" />
            <div className="skeleton h-12 w-full rounded-control" />
          </div>
        ))}
        <div className="skeleton mt-2 h-12 w-full rounded-control" />
      </div>
      {emailLinkEnabled && <div className="skeleton h-11 w-full rounded-control" aria-hidden="true" />}
      <div className="skeleton mx-auto h-5 w-48 rounded-micro" aria-hidden="true" />
    </div>
  );
}

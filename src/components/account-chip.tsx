import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { SignedIn, SignedOut, UserButton } from "@/lib/auth/gates";
import { useCurrentUserState } from "@/lib/auth/use-current-user";

export function AccountChip({ mobileMenu }: { mobileMenu: (content: ReactNode) => ReactNode }) {
  const { isPending } = useCurrentUserState();
  if (isPending) {
    return <div className="h-8 w-[44px] shrink-0 animate-pulse rounded-full bg-elevated sm:w-24" />;
  }
  const account = (
    <div className="min-w-0 [&_button]:min-h-[44px] [&_button]:min-w-[44px] [&_button]:max-w-[65%]">
      <UserButton />
    </div>
  );
  return (
    <div className="flex min-w-0 items-center gap-3 text-fg">
      <SignedOut>
        <Link
          to="/login"
          className="inline-flex min-h-[44px] items-center rounded-full border border-border bg-fg/5 px-4 text-sm font-medium text-fg backdrop-blur-md transition-interactive hover:bg-fg/10 active:scale-[0.97]"
        >
          Sign in
        </Link>
      </SignedOut>
      <SignedIn>
        <div className="sm:hidden">{mobileMenu(account)}</div>
        <div className="hidden max-w-64 sm:block">{account}</div>
      </SignedIn>
    </div>
  );
}

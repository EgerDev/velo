import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { SignedIn, SignedOut, UserButton } from "@/lib/auth/gates";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { GUEST } from "@/lib/guest-copy";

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
        <span className="hidden text-xs text-subtle lg:inline">{GUEST.chip}</span>
        <Link
          to="/login"
          className="glass inline-flex min-h-[44px] items-center rounded-md px-2 sm:px-4 text-sm font-medium text-fg transition-[transform,box-shadow] duration-[var(--motion-quick)] hover:shadow-[var(--shadow-border-hover)] active:scale-[0.96]"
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
